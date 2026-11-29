// `/goal` argument parsing, the same grammar as Claude Code's command.

export const MAX_CONDITION = 4_000
export const CLEAR_WORDS = new Set(["clear", "stop", "off", "reset", "none", "cancel"])
export const USAGE = "Usage: /goal <condition> | /goal (status) | /goal clear"

export type GoalCommand =
  | { kind: "status" }
  | { kind: "clear" }
  | { kind: "set"; condition: string }
  | { kind: "invalid"; message: string }

export function parseCommand(raw: string): GoalCommand {
  const text = unquote(raw.trim())
  if (text === "") return { kind: "status" }
  if (CLEAR_WORDS.has(text.toLowerCase())) return { kind: "clear" }
  if (text.length > MAX_CONDITION)
    return {
      kind: "invalid",
      message: `A goal condition is limited to ${MAX_CONDITION} characters (got ${text.length}).`,
    }
  return { kind: "set", condition: text }
}

/** `/goal "tests pass"` and `/goal tests pass` set the same condition. */
export function unquote(text: string): string {
  const quoted = /^(["'“‘])([\s\S]*)(["'”’])$/.exec(text)
  if (!quoted) return text
  const pairs: Record<string, string> = { '"': '"', "'": "'", "“": "”", "‘": "’" }
  return pairs[quoted[1] ?? ""] === quoted[3] ? (quoted[2] ?? "").trim() : text
}
