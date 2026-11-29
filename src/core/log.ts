// OPENCODE_GOAL_LOG=<file> appends one line per event. Off by default; stderr would garble the TUI.

import { appendFileSync } from "node:fs"

export function log(message: string, extra?: unknown): void {
  const file = process.env.OPENCODE_GOAL_LOG
  if (!file) return
  try {
    const detail = extra === undefined ? "" : ` ${typeof extra === "string" ? extra : JSON.stringify(extra, errorReplacer)}`
    appendFileSync(file, `${new Date().toISOString()} [${process.pid}] ${message}${detail}\n`)
  } catch {
    /* diagnostics must never break the plugin */
  }
}

function errorReplacer(_key: string, value: unknown) {
  return value instanceof Error ? { name: value.name, message: value.message } : value
}
