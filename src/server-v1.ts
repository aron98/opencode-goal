// OpenCode 1.x server adapter: `server(input, options)` returning hooks.
//
// - `/goal` is added to the config as a `$ARGUMENTS` command and handled in `command.execute.before`: setting a goal
//   turns the command's message into the kickoff; status and clear throw, which aborts the command and shows the text.
// - The loop runs on the `session.idle` event: the evaluator judges the transcript, and a continuation is sent with
//   `client.session.promptAsync` while the condition does not hold.
// - 1.x has no one-off generate call, so the evaluator runs in a temporary child session on `small_model`, with all
//   tools disabled, and the transcript inlined. The child session is deleted afterwards.

import type { Hooks, PluginInput } from "@opencode-ai/plugin"
import { USAGE, parseCommand } from "./core/command.ts"
import { log } from "./core/log.ts"
import { describe, truncate } from "./core/format.ts"
import { decide, errorText, looksLikeOverflow, parseVerdict } from "./core/loop.ts"
import { JUDGE_SYSTEM, judgePrompt, kickoff, markerOf } from "./core/prompts.ts"
import { BOOT, GoalStore, haltOrphans, halt, isAlive, newGoal, resume, type GoalState } from "./core/state.ts"
import {
  lastError,
  lastSelection,
  renderTranscript,
  textOf,
  tokenSum,
  tokensSince,
  usedToolsSince,
  type V1Message,
  type V1Part,
} from "./core/transcript.ts"

type ModelRef = { providerID: string; modelID: string }

export function parseModel(spec: unknown): ModelRef | undefined {
  if (typeof spec !== "string") return undefined
  const slash = spec.indexOf("/")
  if (slash <= 0 || slash === spec.length - 1) return undefined
  return { providerID: spec.slice(0, slash), modelID: spec.slice(slash + 1) }
}

export default async function serverV1(input: PluginInput): Promise<Hooks> {
  const { client } = input
  const store = new GoalStore()
  haltOrphans(store)
  /** Sessions whose idle check is running: one check per session at a time. */
  const checking = new Set<string>()
  /** Evaluator child sessions, whose own events are ignored. */
  const evaluators = new Set<string>()

  async function messagesOf(sessionID: string): Promise<V1Message[]> {
    const res = await client.session.messages({ path: { id: sessionID } })
    return (res.data ?? []) as unknown as V1Message[]
  }

  async function evaluate(sessionID: string, goal: GoalState, messages: V1Message[]) {
    const config = ((await client.config.get()).data ?? {}) as { small_model?: string; model?: string }
    const selection = lastSelection(messages)
    const candidates = [parseModel(config.small_model), selection.model ?? parseModel(config.model)].filter(
      (m, i, all): m is ModelRef => !!m && all.findIndex((o) => o?.providerID === m.providerID && o?.modelID === m.modelID) === i,
    )
    const prompt = judgePrompt({ goal, shells: [], transcript: renderTranscript(messages) })
    let tokens = 0
    for (const model of candidates.length ? candidates : [undefined]) {
      const child = (await client.session.create({ body: { parentID: sessionID, title: "goal evaluation" } })).data
      if (!child) throw new Error("could not create the evaluator session")
      evaluators.add(child.id)
      try {
        log("evaluator model", model ?? "default")
        for (let attempt = 0; attempt < 2; attempt++) {
          const res = await client.session.prompt({
            path: { id: child.id },
            body: {
              ...(model ? { model } : {}),
              system: JUDGE_SYSTEM,
              tools: { "*": false },
              parts: [{ type: "text", text: prompt }],
            },
          })
          const data = res.data as { info?: { tokens?: V1Message["info"]["tokens"]; error?: unknown }; parts?: V1Part[] } | undefined
          if (data?.info?.error) throw new Error(errorText((data.info.error as { data?: unknown }).data ?? data.info.error))
          tokens += tokenSum(data?.info?.tokens)
          const verdict = parseVerdict(textOf(data?.parts ?? []))
          if (verdict) return { verdict, tokens }
          log("unusable verdict", textOf(data?.parts ?? []))
        }
        return undefined
      } catch (error) {
        if (!looksLikeOverflow(error)) throw error
        log("evaluator request too large", { model, error: errorText(error) })
      } finally {
        evaluators.delete(child.id)
        void client.session.delete({ path: { id: child.id } }).catch(() => {})
      }
    }
    return undefined
  }

  async function idle(sessionID: string) {
    const goal = store.read(sessionID)
    if (goal?.status !== "active") return
    if (goal.owner.boot !== BOOT) {
      if (goal.owner.pid !== process.pid && isAlive(goal.owner.pid)) return
      store.replace(goal, halt(goal, "OpenCode restarted while the goal was active"))
      return
    }
    const messages = await messagesOf(sessionID)
    const failed = lastError(messages)
    if (failed) {
      store.replace(goal, halt(goal, failed.aborted ? "Stopped by the user" : `The turn ended with an error: ${failed.message}`))
      return
    }
    const judged = await evaluate(sessionID, goal, messages)
    const latest = store.read(sessionID)
    if (!latest || latest.id !== goal.id || latest.status !== "active" || latest.updatedAt !== goal.updatedAt) return
    if (!judged) {
      store.replace(latest, halt(latest, "The evaluator gave no usable verdict"))
      return
    }
    const counted = tokensSince(messages, latest.countedUntil)
    const action = decide(latest, {
      verdict: judged.verdict,
      usedTools: usedToolsSince(messages, latest.id),
      shellsRunning: false,
      tokens: counted.tokens + judged.tokens,
      countedUntil: counted.until,
    })
    log("verdict", { sessionID, verdict: judged.verdict, action: action.type, turns: action.next.turns, stalls: action.next.stalls })
    if (action.type !== "continue") {
      store.replace(latest, action.next)
      return
    }
    // 1.x can publish session.idle before an aborted turn's error is stored: look once more before continuing.
    const fresh = await messagesOf(sessionID)
    const late = lastError(fresh)
    if (late) {
      store.replace(latest, halt(latest, late.aborted ? "Stopped by the user" : `The turn ended with an error: ${late.message}`))
      return
    }
    if (!store.replace(latest, action.next)) return
    const { agent, model } = lastSelection(messages)
    await client.session.promptAsync({
      path: { id: sessionID },
      body: {
        ...(agent ? { agent } : {}),
        ...(model ? { model } : {}),
        // The visible line is short; the full instructions are a synthetic part, which the model reads but the TUI hides.
        parts: [
          { type: "text", text: `◎ Goal not met: ${truncate(judged.verdict.reason, 300)}` },
          { type: "text", text: action.text, synthetic: true },
        ],
      },
    })
  }

  return {
    config: async (config) => {
      const commands = ((config as { command?: Record<string, unknown> }).command ??= {})
      commands.goal ??= {
        template: "$ARGUMENTS",
        description: "keep working until a condition holds (/goal clear to stop)",
      }
    },

    "command.execute.before": async (input, output) => {
      if (input.command !== "goal") return
      const command = parseCommand(input.arguments ?? "")
      const goal = store.read(input.sessionID)
      if (command.kind === "status") throw new Error(goal ? describe(goal) : `No goal set.\n${USAGE}`)
      if (command.kind === "invalid") throw new Error(command.message)
      if (command.kind === "clear") {
        if (!goal) throw new Error("No goal set.")
        store.remove(input.sessionID)
        throw new Error(`Goal cleared: ${truncate(goal.condition, 200)}`)
      }
      const created = newGoal(input.sessionID, command.condition)
      store.write(created)
      // The command's message becomes the kickoff: a short visible line plus the instructions as a synthetic part.
      // The host keeps its reference to `output.parts`, so the array is edited in place, never replaced.
      const parts = output.parts as unknown as { type: string; text?: string; synthetic?: boolean }[]
      const visible = `◎ Goal: ${command.condition}`
      const first = parts.findIndex((part) => part.type === "text")
      for (let i = parts.length - 1; i > first; i--) if (parts[i]!.type === "text") parts.splice(i, 1)
      if (first === -1) parts.unshift({ type: "text", text: visible })
      else parts[first]!.text = visible
      parts.push({ type: "text", text: kickoff(created), synthetic: true })
    },

    // A halted goal picks up again with the user's next message.
    "chat.message": async (input, output) => {
      const goal = store.read(input.sessionID)
      if (goal?.status !== "halted") return
      if (textOf(output.parts as unknown as V1Part[]).includes(markerOf(goal.id))) return
      store.write(resume(goal))
    },

    event: async ({ event }) => {
      if (event.type === "session.deleted") {
        store.remove(event.properties.info.id)
        return
      }
      if (event.type === "session.error") {
        const sessionID = event.properties.sessionID
        const error = event.properties.error as { name?: string; data?: { message?: string } } | undefined
        if (!sessionID || evaluators.has(sessionID)) return
        const goal = store.read(sessionID)
        if (goal?.status !== "active") return
        const reason = error?.name === "MessageAbortedError" ? "Stopped by the user" : `The session failed: ${error?.data?.message ?? error?.name ?? "unknown error"}`
        store.replace(goal, halt(goal, reason))
        return
      }
      if (event.type !== "session.idle") return
      const sessionID = event.properties.sessionID
      if (evaluators.has(sessionID) || checking.has(sessionID)) return
      checking.add(sessionID)
      // Not awaited: the event bus must not wait for the evaluator.
      void idle(sessionID)
        .catch((error) => {
          log("goal loop failed", error)
          const goal = store.read(sessionID)
          if (goal?.status === "active") store.replace(goal, halt(goal, `The goal loop stopped after an error: ${errorText(error)}`))
        })
        .finally(() => checking.delete(sessionID))
    },
  }
}
