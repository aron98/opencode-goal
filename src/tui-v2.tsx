/** @jsxImportSource @opentui/solid */
// OpenCode 2.x TUI adapter (`setup(ctx)`): the timer in the prompt footer, and a warning when the built-in /goal
// plugin is still active (two /goal implementations would fight over the same command).

import type { Plugin } from "@opencode/plugin/tui"
import { createRoot } from "solid-js"
import { GoalStore } from "./core/state.ts"
import { GoalIndicator, colorsFrom, createClock, watchTransitions } from "./tui-shared.tsx"

type Ctx = Parameters<Plugin.Definition["setup"]>[0]

const BUILTIN = "opencode.goal"

const setup = (ctx: Ctx) =>
  createRoot((dispose) => {
    const store = new GoalStore()
    const now = createClock()
    const colors = () => colorsFrom(ctx.theme)
    const removeSlot = ctx.ui.slot({
      append: "prompt.footer.status",
      render: (input) => <GoalIndicator store={store} sessionID={() => input.sessionID} now={now} colors={colors} />,
    })
    const stop = watchTransitions(
      store,
      (sessionID) => ctx.data.session.get(sessionID) !== undefined,
      (toast) => ctx.ui.toast.show({ variant: toast.variant, title: toast.title, message: toast.message, sessionID: toast.sessionID }),
    )
    void warnAboutBuiltin(ctx)
    return () => {
      stop()
      removeSlot()
      dispose()
    }
  })

async function warnAboutBuiltin(ctx: Ctx) {
  try {
    const res = (await ctx.client.plugin.list()) as unknown as { data?: { id?: string; state?: { status?: string } }[] }
    const builtin = (res.data ?? []).find((p) => p.id === BUILTIN)
    if (!builtin || builtin.state?.status === "failed") return
    ctx.ui.toast.show({
      variant: "warning",
      title: "opencode-goal: built-in /goal is active",
      message: `Add "-${BUILTIN}" to "plugins" in opencode.json so only one /goal runs.`,
      duration: 15_000,
    })
  } catch {
    /* plugin listing is optional */
  }
}

export default setup
