// OpenCode 2.x server adapter: `setup(ctx)`.
//
// - `/goal` is a server command (`ctx.command.transform`).
// - The loop runs in the `experimental.idle` session hook: it fires when a session finishes model work and would go
//   idle. A synthetic message admitted there continues the same execution, like Claude Code's Stop hook. When the
//   session's own background shell or subagent finishes, the session wakes and the hook runs again.
// - The evaluator is `ctx.session.generate` (one-off, not added to history) redirected to the small model (the
//   `title` agent's model, which is where 2.x puts the legacy `small_model`) via `experimental.model.resolve`.

import type { Plugin } from "@opencode/plugin"
import { USAGE, parseCommand } from "./core/command.ts"
import { log } from "./core/log.ts"
import { describe, truncate } from "./core/format.ts"
import { decide, errorText, looksLikeOverflow, parseVerdict, type Verdict } from "./core/loop.ts"
import { judgePrompt, kickoff, markerOf } from "./core/prompts.ts"
import { BOOT, GoalStore, haltOrphans, halt, isAlive, newGoal, resume, type GoalState } from "./core/state.ts"

type Ctx = Plugin.Context
type ModelRef = { id: string; providerID: string; variant?: string }
type Background = { kind: string; sessionID: string; command?: string }
type Message = {
  type: string
  time?: { created: number }
  text?: string
  metadata?: Record<string, unknown>
  content?: { type: string }[]
  tokens?: { input?: number; output?: number; reasoning?: number }
}

export default async function setupV2(ctx: Ctx): Promise<() => Promise<void>> {
  const store = new GoalStore()
  haltOrphans(store)

  /** Sessions whose next `generate` request is the evaluator, mapped to the model it should use. */
  const evaluatorModel = new Map<string, ModelRef>()
  /** One compaction per goal round when even the session's model cannot take the evaluator request. */
  const compacted = new Set<string>()

  const registrations = [
    await ctx.session.hook("experimental.model.resolve", (event) => {
      if (event.kind !== "generate") return
      const model = evaluatorModel.get(event.sessionID)
      // The host only allows a model of the same provider here.
      if (!model) return
      if (model.providerID !== event.model.providerID) {
        log("small model is from another provider; evaluating with the session model", { small: model, session: event.model })
        return
      }
      log("evaluator model", model)
      event.model = { ...model } as typeof event.model
    }),

    await ctx.session.hook("experimental.idle", async (event) => {
      try {
        await idle(event.sessionID, event.background as readonly Background[])
      } catch (error) {
        log("goal loop failed", error)
        haltActive(event.sessionID, `The goal loop stopped after an error: ${errorText(error)}`)
      }
    }),

    // A halted goal picks up again with the user's next message.
    await ctx.session.hook("prompt", (event) => {
      if (event.metadata?.source === "goal") return
      const goal = store.read(event.sessionID)
      if (goal?.status === "halted") store.write(resume(goal))
    }),

    await ctx.command.transform((editor) => {
      editor.add({
        name: "goal",
        description: "keep working until a condition holds (/goal clear to stop)",
        execute: async (input) => {
          const command = parseCommand(input.prompt.text ?? "")
          const goal = store.read(input.sessionID)
          // Errors are how a 2.x command reports text back to the user.
          if (command.kind === "status") throw new Error(goal ? describe(goal) : `No goal set.\n${USAGE}`)
          if (command.kind === "invalid") throw new Error(command.message)
          if (command.kind === "clear") {
            if (!goal) throw new Error("No goal set.")
            store.remove(input.sessionID)
            return
          }
          const created = newGoal(input.sessionID, command.condition)
          store.write(created)
          const metadata = { source: "goal", goalID: created.id }
          const prompt = input.prompt as typeof input.prompt & { files?: unknown[]; agents?: unknown[]; skills?: unknown[] }
          const attached = [prompt.files, prompt.agents, prompt.skills].some((items) => items !== undefined && items.length > 0)
          // Only a prompt can carry attachments; otherwise a described synthetic message shows as one notice row.
          if (attached) {
            await ctx.session.prompt({ ...(prompt as object), sessionID: input.sessionID, text: kickoff(created), metadata, delivery: input.delivery } as never)
            return
          }
          await ctx.session.synthetic({
            sessionID: input.sessionID,
            text: kickoff(created),
            description: `Goal: ${truncate(command.condition, 120)}`,
            metadata,
            delivery: input.delivery,
          })
        },
      })
    }),
  ]

  function haltActive(sessionID: string, reason: string) {
    const goal = store.read(sessionID)
    if (goal?.status === "active") store.replace(goal, halt(goal, reason))
  }

  async function idle(sessionID: string, background: readonly Background[]) {
    const goal = store.read(sessionID)
    if (goal?.status !== "active") return
    if (goal.owner.boot !== BOOT) {
      // Another live OpenCode process drives this goal; a dead one means a restart.
      if (goal.owner.pid !== process.pid && isAlive(goal.owner.pid)) return
      store.replace(goal, halt(goal, "OpenCode restarted while the goal was active"))
      return
    }
    // The session's own subagent, image or script wakes it with its notice, and this hook runs again then.
    if (background.some((work) => work.kind !== "shell" && work.sessionID === sessionID)) return
    // Only the session's own shells wake it when they finish.
    const shells = background.flatMap((work) => (work.kind === "shell" && work.sessionID === sessionID && work.command ? [work.command] : []))

    const messages = ((await ctx.session.context({ sessionID })) ?? []) as unknown as Message[]
    const judged = await judge(sessionID, goal, shells)
    if (judged === "compacting") return

    const latest = store.read(sessionID)
    if (!latest || latest.id !== goal.id || latest.status !== "active" || latest.updatedAt !== goal.updatedAt) return
    if (!judged) {
      store.replace(latest, halt(latest, "The evaluator gave no usable verdict"))
      return
    }
    const counted = tokensSince(messages, latest.countedUntil)
    const action = decide(latest, {
      verdict: judged.verdict,
      usedTools: usedTools(messages, latest.id),
      shellsRunning: shells.length > 0,
      tokens: counted.tokens + judged.tokens,
      countedUntil: counted.until,
    })
    log("verdict", { sessionID, verdict: judged.verdict, action: action.type, turns: action.next.turns, stalls: action.next.stalls })
    compacted.delete(`${latest.id}:${latest.turns}`)
    if (!store.replace(latest, action.next)) return
    if (action.type !== "continue") return
    await ctx.session.synthetic({
      sessionID,
      text: action.text,
      description: `Goal not met: ${truncate(judged.verdict.reason, 160)}`,
      metadata: { source: "goal", goalID: latest.id },
    })
  }

  async function smallModel(): Promise<ModelRef | undefined> {
    try {
      const agent = await ctx.agent.get({ agentID: "title" })
      return (agent as { data?: { model?: ModelRef } }).data?.model
    } catch {
      return undefined
    }
  }

  /** The verdict and the evaluator's tokens, "compacting" when a compaction was started, undefined when unusable. */
  async function judge(sessionID: string, goal: GoalState, shells: readonly string[]) {
    const prompt = judgePrompt({ goal, shells })
    const small = await smallModel()
    let tokens = 0
    let answered = false
    // The small model first; the session's own model when the history is too large for it.
    for (const model of small ? [small, undefined] : [undefined]) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (model) evaluatorModel.set(sessionID, model)
          const result = await ctx.session.generate({ sessionID, prompt })
          answered = true
          tokens += (result.tokens?.input ?? 0) + (result.tokens?.output ?? 0) + (result.tokens?.reasoning ?? 0)
          const verdict: Verdict | undefined = parseVerdict(result.text)
          if (verdict) return { verdict, tokens }
          log("unusable verdict", result.text)
        } catch (error) {
          if (!looksLikeOverflow(error)) throw error
          log("evaluator request too large", { model, error: errorText(error) })
          break
        } finally {
          evaluatorModel.delete(sessionID)
        }
      }
      if (answered) return undefined // the model answered, just not usably
    }
    const key = `${goal.id}:${goal.turns}`
    if (compacted.has(key)) {
      store.replace(goal, halt(goal, "The evaluator request is too large even after compaction"))
      return "compacting" as const
    }
    compacted.add(key)
    // The host compacts before going idle, then runs the idle hook again on the smaller history.
    await ctx.session.compact({ sessionID })
    return "compacting" as const
  }

  // Interruptions and failures halt the loop (the goal stays set); deleted sessions drop their goal.
  const events = ctx.event.subscribe({
    types: ["session.execution.interrupted", "session.execution.failed", "session.deleted"],
  } as never)[Symbol.asyncIterator]()
  void (async () => {
    try {
      for (;;) {
        const next = await events.next()
        if (next.done) return
        const event = next.value as { type: string; data: { sessionID: string; reason?: string; error?: { message?: string } } }
        const sessionID = event.data.sessionID
        if (event.type === "session.deleted") store.remove(sessionID)
        else if (event.type === "session.execution.failed")
          haltActive(sessionID, `The session failed: ${event.data.error?.message ?? "unknown error"}`)
        // Shutdown interrupts too; the next process sees the dead owner and halts the goal then.
        else if (event.type === "session.execution.interrupted" && event.data.reason === "user")
          haltActive(sessionID, "Stopped by the user")
      }
    } catch (error) {
      log("event stream ended", error)
    }
  })()

  return async () => {
    await events.return?.()
    await Promise.all(registrations.map((r) => r.dispose().catch(() => {})))
  }
}

function usedTools(messages: readonly Message[], goalID: string): boolean {
  const marker = markerOf(goalID)
  const start = messages.findLastIndex(
    (m) => (m.type === "synthetic" || m.type === "user") && (m.metadata?.goalID === goalID || m.text?.includes(marker)),
  )
  if (start === -1) return true
  return messages.slice(start + 1).some((m) => m.type === "assistant" && (m.content ?? []).some((part) => part.type === "tool"))
}

function tokensSince(messages: readonly Message[], since: number) {
  let tokens = 0
  let until = since
  for (const m of messages) {
    const created = m.time?.created ?? 0
    if (m.type !== "assistant" || created <= since) continue
    tokens += (m.tokens?.input ?? 0) + (m.tokens?.output ?? 0) + (m.tokens?.reasoning ?? 0)
    until = Math.max(until, created)
  }
  return { tokens, until }
}
