/** @jsxImportSource @opentui/solid */
// OpenCode 1.x TUI adapter (tui.json plugin entry, `tui(api, options)`): the timer right of the session prompt.

import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { createRoot } from "solid-js"
import { GoalStore } from "./core/state.ts"
import { GoalIndicator, colorsFrom, createClock, watchTransitions } from "./tui-shared.tsx"

export default async function tuiV1(api: TuiPluginApi) {
  const store = new GoalStore()
  createRoot((dispose) => {
    const now = createClock()
    const colors = () => colorsFrom(api.theme.current)
    api.slots.register({
      order: 100,
      slots: {
        session_prompt_right: (_ctx, props) => (
          <GoalIndicator store={store} sessionID={() => props.session_id} now={now} colors={colors} />
        ),
      },
    })
    const stop = watchTransitions(
      store,
      (sessionID) => api.state.session.get(sessionID) !== undefined,
      (toast) => api.ui.toast({ variant: toast.variant, title: toast.title, message: toast.message }),
    )
    api.lifecycle.onDispose(() => {
      stop()
      dispose()
    })
  })
}
