// Goal state: one JSON file per session, shared by the server half (which writes it) and the TUI half (which
// only reads it to draw the timer). Plain files work the same on OpenCode 1.x and 2.x, and across processes.

import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

/**
 * - active: the loop runs; every finished turn is checked against the condition.
 * - halted: the goal stays set but the loop stopped (no progress, interrupted, error, restart). The next message the
 *   user sends resumes it.
 * - met / failed: the evaluator decided; the timer stops.
 */
export type GoalStatus = "active" | "halted" | "met" | "failed"

export interface GoalState {
  v: 1
  id: string
  sessionID: string
  condition: string
  status: GoalStatus
  startedAt: number
  /** Set when the goal reached met or failed. */
  endedAt?: number
  updatedAt: number
  /** Turns the evaluator has checked. */
  turns: number
  /** Consecutive "not met" turns in which the agent used no tool. */
  stalls: number
  /** The evaluator's latest reason, or why the loop halted. */
  reason?: string
  /** Tokens spent on the goal: the agent's turns plus the evaluator's calls. */
  tokens: number
  /** Assistant messages already counted into `tokens`. */
  countedUntil: number
  /** The server process that drives the goal. */
  owner: { pid: number; boot: string }
}

/** Identifies this process: a goal armed by another process is not driven by this one. */
export const BOOT = randomUUID()

export const owner = () => ({ pid: process.pid, boot: BOOT })

export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.OPENCODE_GOAL_STATE_DIR) return env.OPENCODE_GOAL_STATE_DIR
  const base = env.XDG_STATE_HOME || path.join(homedir(), ".local", "state")
  return path.join(base, "opencode-goal")
}

const SAFE_ID = /^[A-Za-z0-9_.-]+$/

export class GoalStore {
  readonly dir: string
  constructor(dir: string = stateDir()) {
    this.dir = dir
  }

  private file(sessionID: string) {
    if (!SAFE_ID.test(sessionID)) throw new Error(`unexpected session id: ${sessionID}`)
    return path.join(this.dir, `${sessionID}.json`)
  }

  read(sessionID: string): GoalState | undefined {
    try {
      return parseState(readFileSync(this.file(sessionID), "utf8"))
    } catch {
      return undefined
    }
  }

  /** Atomic: readers never see a half-written file. */
  write(goal: GoalState): void {
    mkdirSync(this.dir, { recursive: true })
    const target = this.file(goal.sessionID)
    const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    writeFileSync(tmp, JSON.stringify(goal, null, 2))
    renameSync(tmp, target)
  }

  remove(sessionID: string): void {
    rmSync(this.file(sessionID), { force: true })
  }

  /**
   * The loop's own writes apply only to the goal they were decided on: a `/goal clear`, a new goal or a halt that
   * landed while the evaluator ran wins. Returns whether the write happened.
   */
  replace(expected: GoalState, next: GoalState): boolean {
    const current = this.read(expected.sessionID)
    if (!current || current.id !== expected.id || current.updatedAt !== expected.updatedAt) return false
    this.write(next)
    return true
  }

  list(): GoalState[] {
    let names: string[]
    try {
      names = readdirSync(this.dir)
    } catch {
      return []
    }
    return names
      .filter((name) => name.endsWith(".json"))
      .flatMap((name) => {
        const goal = this.read(name.slice(0, -5))
        return goal ? [goal] : []
      })
  }
}

export function parseState(text: string): GoalState | undefined {
  const value = JSON.parse(text) as Partial<GoalState>
  if (value?.v !== 1 || typeof value.id !== "string" || typeof value.sessionID !== "string") return undefined
  if (typeof value.condition !== "string" || typeof value.startedAt !== "number") return undefined
  if (!["active", "halted", "met", "failed"].includes(value.status as string)) return undefined
  return value as GoalState
}

export function newGoal(sessionID: string, condition: string, now = Date.now()): GoalState {
  return {
    v: 1,
    id: randomUUID(),
    sessionID,
    condition,
    status: "active",
    startedAt: now,
    updatedAt: now,
    turns: 0,
    stalls: 0,
    tokens: 0,
    countedUntil: now,
    owner: owner(),
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** Halts the active goals whose server process is gone: nothing drives them any more. */
export function haltOrphans(store: GoalStore, now = Date.now()): void {
  for (const goal of store.list()) {
    if (goal.status !== "active" || goal.owner.boot === BOOT || isAlive(goal.owner.pid)) continue
    store.replace(goal, halt(goal, "OpenCode restarted while the goal was active", now))
  }
}

export function halt(goal: GoalState, reason: string, now = Date.now()): GoalState {
  return { ...goal, status: "halted", reason, updatedAt: now }
}

/** A halted goal picks up again when the user sends a message; this process now drives it. */
export function resume(goal: GoalState, now = Date.now()): GoalState {
  return { ...goal, status: "active", stalls: 0, updatedAt: now, owner: owner() }
}
