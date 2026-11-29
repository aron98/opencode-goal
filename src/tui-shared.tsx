/** @jsxImportSource @opentui/solid */
// What both TUI adapters share: the ticking indicator and the toasts on goal transitions. The TUI only reads the
// goal files the server half writes.

import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, onCleanup } from "solid-js"
import { describe, elapsed, formatElapsed, indicatorLabel, truncate } from "./core/format.ts"
import { GoalStore, type GoalState } from "./core/state.ts"

/** How long a met or failed goal stays on screen after it ended. */
export const SHOW_FINISHED_MS = 10 * 60_000
/** Below this terminal width only the symbol and the time are shown. */
const NARROW = 90

export type Colors = { active: unknown; halted: unknown; met: unknown; failed: unknown }

const FALLBACK: Colors = { active: "#5c9cf5", halted: "#f5a742", met: "#7fd88f", failed: "#e06c75" }

/** Theme colors when the host offers them (both lines name them primary/warning/success/error). */
export function colorsFrom(theme: unknown): Colors {
  const t = (theme ?? {}) as Record<string, unknown>
  return {
    active: t.primary ?? FALLBACK.active,
    halted: t.warning ?? FALLBACK.halted,
    met: t.success ?? FALLBACK.met,
    failed: t.error ?? FALLBACK.failed,
  }
}

export function visible(goal: GoalState | undefined, now: number): goal is GoalState {
  if (!goal) return false
  if (goal.status === "active" || goal.status === "halted") return true
  return now - (goal.endedAt ?? goal.updatedAt) < SHOW_FINISHED_MS
}

/** One clock for every indicator: re-reads the goal files and re-renders once a second. */
export function createClock() {
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))
  return now
}

export function GoalIndicator(props: {
  store: GoalStore
  sessionID: () => string | undefined
  now: () => number
  colors: () => Colors
}) {
  const size = useTerminalDimensions()
  const goal = () => {
    props.now() // re-read every tick
    const id = props.sessionID()
    return id ? props.store.read(id) : undefined
  }
  return (
    <>
      {(() => {
        const g = goal()
        const now = props.now()
        if (!visible(g, now)) return null
        return <text fg={props.colors()[g.status] as string}>{indicatorLabel(g, now, size().width < NARROW)}</text>
      })()}
    </>
  )
}

export type Toast = { variant: "info" | "success" | "warning" | "error"; title: string; message: string; sessionID: string }

/** The toast for a goal change in one session, if the change is worth one. */
export function transition(before: GoalState | undefined, after: GoalState | undefined, now = Date.now()): Toast | undefined {
  if (before && !after) return { variant: "info", title: "Goal cleared", message: truncate(before.condition, 160), sessionID: before.sessionID }
  if (!after || (before?.id === after.id && before.status === after.status)) return undefined
  const sessionID = after.sessionID
  const time = formatElapsed(elapsed(after, now))
  if (after.status === "met")
    return { variant: "success", title: `Goal achieved in ${time}`, message: truncate(after.reason ?? after.condition, 240), sessionID }
  if (after.status === "failed")
    return { variant: "error", title: `Goal failed after ${time}`, message: truncate(after.reason ?? after.condition, 240), sessionID }
  if (after.status === "halted")
    return { variant: "warning", title: "Goal halted, send a message to resume", message: truncate(after.reason ?? "", 240), sessionID }
  if (after.status === "active" && before?.id !== after.id)
    return { variant: "info", title: "Goal set", message: truncate(after.condition, 160), sessionID }
  return undefined
}

/**
 * Polls the goal files of the sessions this TUI knows and reports transitions. Returns a stop function.
 * `known` filters out goals of other OpenCode instances sharing the state directory.
 */
export function watchTransitions(store: GoalStore, known: (sessionID: string) => boolean, show: (toast: Toast) => void) {
  let last = new Map<string, GoalState>()
  let first = true
  const tick = () => {
    const current = new Map(store.list().filter((g) => known(g.sessionID)).map((g) => [g.sessionID, g]))
    if (!first) {
      for (const [id, goal] of current) {
        const toast = transition(last.get(id), goal)
        if (toast) show(toast)
      }
      for (const [id, goal] of last) if (!current.has(id) && known(id)) show(transition(goal, undefined)!)
    }
    first = false
    last = current
  }
  tick()
  const timer = setInterval(tick, 1000)
  return () => clearInterval(timer)
}

export { describe }
