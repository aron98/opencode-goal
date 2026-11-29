// Human-readable goal text: the timer label, the `/goal` status report and toast messages.

import type { GoalState } from "./state.ts"

/** 45s, 12m 05s, 1h 02m, 2d 03h. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const s = total % 60
  const m = Math.floor(total / 60) % 60
  const h = Math.floor(total / 3600) % 24
  const d = Math.floor(total / 86400)
  const pad = (n: number) => String(n).padStart(2, "0")
  if (d > 0) return `${d}d ${pad(h)}h`
  if (h > 0) return `${h}h ${pad(m)}m`
  if (m > 0) return `${m}m ${pad(s)}s`
  return `${s}s`
}

export function elapsed(goal: GoalState, now = Date.now()): number {
  return (goal.endedAt ?? now) - goal.startedAt
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

const WORD: Record<GoalState["status"], string> = {
  active: "active",
  halted: "halted",
  met: "met",
  failed: "failed",
}

/** The always-visible indicator: `◎ /goal active · 12m 05s`. */
export function indicatorLabel(goal: GoalState, now = Date.now(), narrow = false): string {
  const time = formatElapsed(elapsed(goal, now))
  if (narrow) return `◎ ${time}`
  // Active is the common case and the footer is crowded while the agent works, so it is the shortest.
  return goal.status === "active" ? `◎ /goal · ${time}` : `◎ /goal ${WORD[goal.status]} · ${time}`
}

export function truncate(text: string, length: number): string {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > length ? `${line.slice(0, length - 1)}…` : line
}

/** What a bare `/goal` reports. */
export function describe(goal: GoalState, now = Date.now()): string {
  const head: Record<GoalState["status"], string> = {
    active: "Goal active",
    halted: "Goal halted (send a message to resume)",
    met: "Goal achieved",
    failed: "Goal failed",
  }
  return [
    `${head[goal.status]}: ${goal.condition}`,
    `Elapsed ${formatElapsed(elapsed(goal, now))} · ${goal.turns} turn${goal.turns === 1 ? "" : "s"} evaluated · ${formatTokens(goal.tokens)} tokens`,
    goal.reason ? `Last reason: ${goal.reason}` : undefined,
  ]
    .filter(Boolean)
    .join("\n")
}
