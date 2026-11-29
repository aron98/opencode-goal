// The text the agent and the evaluator see. Every prompt wraps the condition the same way and escapes it, so a
// condition cannot close the block it sits in.

import { formatElapsed } from "./format.ts"
import type { GoalState } from "./state.ts"

export function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

export function conditionBlock(condition: string): string {
  return `<goal_condition>\n${escape(condition)}\n</goal_condition>`
}

/** Marks the messages the plugin sends, so it can find where the current round started. */
export const markerOf = (goalID: string) => `goal-id="${goalID}"`

export function kickoff(goal: GoalState): string {
  return [
    `<goal_kickoff ${markerOf(goal.id)}>`,
    "The user set a goal. Work toward it until the condition below holds.",
    conditionBlock(goal.condition),
    "After each of your turns an independent evaluator reads the conversation and checks the condition. It cannot run tools, so show concrete evidence in the conversation (command output, test results, file contents) that the condition holds. While it does not hold you will be asked to continue.",
    "Work autonomously. Do not stop to ask for confirmation unless the goal cannot be reached without the user.",
    "</goal_kickoff>",
  ].join("\n")
}

export function continuation(goal: GoalState, reason: string, nextStep?: string): string {
  return [
    `<goal_continuation ${markerOf(goal.id)}>`,
    "The goal is not met yet. Keep working toward it.",
    conditionBlock(goal.condition),
    `Evaluator: ${reason}`,
    nextStep ? `Suggested next step: ${nextStep}` : undefined,
    "Do not stop to ask for confirmation unless the goal cannot be reached without the user.",
    "</goal_continuation>",
  ]
    .filter((line) => line !== undefined)
    .join("\n")
}

export interface JudgeInput {
  goal: GoalState
  /** Commands of the session's own background shells that are still running. */
  shells: readonly string[]
  now?: number
  /** OpenCode 1.x: the evaluator runs in a separate session, so the transcript is inlined. */
  transcript?: string
}

export function judgePrompt(input: JudgeInput): string {
  const { goal, shells } = input
  const now = input.now ?? Date.now()
  const lines = [
    "You are the evaluator of a /goal loop. Do not continue the work, do not call tools and do not address the user.",
    input.transcript === undefined
      ? "Judge the conversation above against the goal condition below."
      : "Judge the conversation transcript below against the goal condition.",
    "",
    conditionBlock(goal.condition),
    "",
    `Progress so far: ${goal.turns} turn${goal.turns === 1 ? "" : "s"} evaluated, ${formatElapsed(now - goal.startedAt)} elapsed since the goal was set.`,
    "",
    shells.length === 0
      ? "No background shells are running."
      : [
          "Background shells still running:",
          ...shells.map((command) => `- ${command}`),
          'Answer "wait" only when the condition depends on the result of one of these shells. Never wait for a long-running server such as a dev server.',
        ].join("\n"),
    "",
    "Rules:",
    '- "met": the conversation shows concrete evidence that the condition holds now. Claims without evidence are not enough. If the condition includes a stop clause (for example "or stop after 20 turns") and that clause is satisfied, the condition is met.',
    '- "impossible": the condition can never be met, or only the user can unblock it (missing credentials, a decision only the user can make). Explain what is needed.',
    '- "not_met": anything else. Say what is still missing and the most useful next step.',
    "",
    "Answer with exactly one JSON object on one line and nothing else, one of:",
    '{"verdict":"met","reason":"<the evidence>"}',
    '{"verdict":"not_met","reason":"<what is still missing>","next_step":"<the most useful next action>"}',
    '{"verdict":"impossible","reason":"<why, and what the user must do>"}',
    ...(shells.length === 0 ? [] : ['{"verdict":"wait","reason":"<the running shell whose result is needed>"}']),
  ]
  if (input.transcript !== undefined) lines.push("", "<transcript>", input.transcript, "</transcript>")
  return lines.join("\n")
}

export const JUDGE_SYSTEM =
  "You evaluate whether a coding agent's goal is met. You only answer with a single JSON object as instructed."
