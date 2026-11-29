// The decision made after every finished turn, independent of the OpenCode version. Adapters gather the facts
// (verdict, tool use), call `decide`, and carry out the returned action.

import { continuation } from "./prompts.ts"
import type { GoalState } from "./state.ts"

/** Consecutive no-tool turns before the loop halts (Claude Code's no-progress guard). The goal stays set. */
export const MAX_STALLS = 3

export type Verdict =
  | { verdict: "met"; reason: string }
  | { verdict: "not_met"; reason: string; next_step?: string }
  | { verdict: "impossible"; reason: string }
  | { verdict: "wait"; reason: string }

/** Evaluators sometimes wrap the JSON in a code fence or add a sentence around it. */
export function parseVerdict(text: string): Verdict | undefined {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start === -1 || end < start) return undefined
  let value: Record<string, unknown>
  try {
    value = JSON.parse(text.slice(start, end + 1))
  } catch {
    return undefined
  }
  const verdict = typeof value.verdict === "string" ? value.verdict.toLowerCase().replace(/[\s-]/g, "_") : ""
  const reason = typeof value.reason === "string" && value.reason.trim() ? value.reason.trim() : undefined
  if (!reason) return undefined
  if (verdict === "met" || verdict === "done") return { verdict: "met", reason }
  if (verdict === "impossible" || verdict === "blocked") return { verdict: "impossible", reason }
  if (verdict === "wait") return { verdict: "wait", reason }
  if (verdict === "not_met" || verdict === "continue") {
    const next = typeof value.next_step === "string" && value.next_step.trim() ? value.next_step.trim() : undefined
    return next ? { verdict: "not_met", reason, next_step: next } : { verdict: "not_met", reason }
  }
  return undefined
}

export interface Facts {
  verdict: Verdict
  /** Whether the agent called any tool since the plugin's last kickoff or continuation. */
  usedTools: boolean
  /** Whether a background shell of the session is still running: only then does "wait" make sense. */
  shellsRunning: boolean
  /** Tokens to add for this round (agent turns since the last check plus the evaluator call). */
  tokens: number
  countedUntil: number
  now?: number
}

export type Action =
  /** Nothing to send: a background shell will wake the session and the check runs again. */
  | { type: "wait"; next: GoalState }
  | { type: "continue"; next: GoalState; text: string }
  | { type: "finish"; next: GoalState }
  | { type: "halt"; next: GoalState }

export function decide(goal: GoalState, facts: Facts): Action {
  const now = facts.now ?? Date.now()
  const base: GoalState = {
    ...goal,
    tokens: goal.tokens + facts.tokens,
    countedUntil: Math.max(goal.countedUntil, facts.countedUntil),
    updatedAt: now,
  }
  const { verdict } = facts
  if (verdict.verdict === "wait") {
    // Without a running shell nothing would wake the session again, so treat it as "not met".
    if (facts.shellsRunning) return { type: "wait", next: { ...base, reason: verdict.reason } }
  }
  const turns = goal.turns + 1
  if (verdict.verdict === "met")
    return { type: "finish", next: { ...base, turns, status: "met", reason: verdict.reason, endedAt: now } }
  if (verdict.verdict === "impossible")
    return { type: "finish", next: { ...base, turns, status: "failed", reason: verdict.reason, endedAt: now } }

  const stalls = facts.usedTools ? 0 : goal.stalls + 1
  if (stalls >= MAX_STALLS)
    return {
      type: "halt",
      next: {
        ...base,
        turns,
        stalls,
        status: "halted",
        reason: `No progress: ${stalls} turns in a row without using a tool. Last evaluation: ${verdict.reason}`,
      },
    }
  const next: GoalState = { ...base, turns, stalls, reason: verdict.reason }
  const nextStep = verdict.verdict === "not_met" ? verdict.next_step : undefined
  return { type: "continue", next, text: continuation(next, verdict.reason, nextStep) }
}

export function looksLikeOverflow(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error)
  return /context.{0,20}(overflow|length|window|limit)|too (long|large)|maximum context|token limit|prompt is too long/i.test(
    text,
  )
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message)
  return String(error)
}
