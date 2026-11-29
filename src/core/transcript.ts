// OpenCode 1.x helpers over `client.session.messages()` output ({ info, parts }[]). Only the fields used here are
// typed, so the helpers stay host-free and unit-testable.

import { markerOf } from "./prompts.ts"

export interface V1Part {
  type: string
  text?: string
  synthetic?: boolean
  tool?: string
  state?: { status?: string; input?: unknown; output?: string; error?: string }
}

export interface V1Tokens {
  input?: number
  output?: number
  reasoning?: number
}

export interface V1Message {
  info: {
    id: string
    role: "user" | "assistant"
    time: { created: number; completed?: number }
    agent?: string
    model?: { providerID: string; modelID: string }
    providerID?: string
    modelID?: string
    tokens?: V1Tokens
    error?: { name?: string; data?: { message?: string } }
  }
  parts: V1Part[]
}

export const tokenSum = (t: V1Tokens | undefined) => (t?.input ?? 0) + (t?.output ?? 0) + (t?.reasoning ?? 0)

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}… [${text.length - max} more chars]` : text)

/** A plain-text transcript for the evaluator, keeping the end (the latest evidence) when it is too long. */
export function renderTranscript(messages: readonly V1Message[], maxChars = 60_000): string {
  const blocks: string[] = []
  for (const message of messages) {
    const lines: string[] = []
    for (const part of message.parts) {
      if (part.type === "text" && part.text?.trim()) lines.push(clip(part.text.trim(), 6_000))
      if (part.type === "tool" && part.tool) {
        const input = part.state?.input === undefined ? "" : clip(JSON.stringify(part.state.input), 600)
        const result =
          part.state?.status === "error"
            ? `error: ${clip(part.state.error ?? "", 1_500)}`
            : part.state?.output !== undefined
              ? clip(part.state.output, 2_500)
              : (part.state?.status ?? "")
        lines.push(`[tool ${part.tool}] ${input}\n→ ${result}`)
      }
    }
    if (lines.length) blocks.push(`${message.info.role === "user" ? "USER" : "ASSISTANT"}:\n${lines.join("\n")}`)
  }
  let text = blocks.join("\n\n")
  if (text.length > maxChars) text = `[earlier conversation omitted]\n…${text.slice(text.length - maxChars)}`
  return text
}

/** Whether the agent called a tool after the plugin's latest kickoff or continuation for this goal. */
export function usedToolsSince(messages: readonly V1Message[], goalID: string): boolean {
  const marker = markerOf(goalID)
  const start = messages.findLastIndex(
    (m) => m.info.role === "user" && m.parts.some((p) => p.type === "text" && p.text?.includes(marker)),
  )
  // Without the marker in view (for example after a compaction) the round counts as progress.
  if (start === -1) return true
  return messages.slice(start + 1).some((m) => m.info.role === "assistant" && m.parts.some((p) => p.type === "tool"))
}

/** Tokens of assistant messages created after `since`, and the newest creation time seen. */
export function tokensSince(messages: readonly V1Message[], since: number): { tokens: number; until: number } {
  let tokens = 0
  let until = since
  for (const m of messages) {
    if (m.info.role !== "assistant" || m.info.time.created <= since) continue
    tokens += tokenSum(m.info.tokens)
    until = Math.max(until, m.info.time.created)
  }
  return { tokens, until }
}

/** The agent and model of the latest user message, so a continuation keeps the session's selection. */
export function lastSelection(messages: readonly V1Message[]) {
  const user = messages.findLast((m) => m.info.role === "user")
  return { agent: user?.info.agent, model: user?.info.model }
}

/** The latest assistant message's error, when the turn ended with one (abort, provider error). */
export function lastError(messages: readonly V1Message[]): { aborted: boolean; message: string } | undefined {
  const last = messages.findLast((m) => m.info.role === "assistant")
  const error = last?.info.error
  if (!error) return undefined
  const aborted = error.name === "MessageAbortedError"
  return { aborted, message: error.data?.message ?? error.name ?? "unknown error" }
}

export function textOf(parts: readonly V1Part[]): string {
  return parts
    .filter((p) => p.type === "text" && p.text)
    .map((p) => p.text)
    .join("\n")
}
