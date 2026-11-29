// opencode-goal TUI entry, one module for both OpenCode lines:
// - 1.x calls `tui(api, options)` (tui.json plugin entry);
// - 2.x calls `setup(ctx)` (loaded from the same package's ./tui export).
// The adapters are loaded on demand so a host never evaluates the other one's code.

import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { Plugin as V2Plugin } from "@opencode/plugin/tui"

const plugin = {
  id: "opencode-goal",
  tui: async (api: TuiPluginApi) => (await import("./tui-v1.tsx")).default(api),
  setup: async (ctx: Parameters<V2Plugin.Definition["setup"]>[0]) => (await import("./tui-v2.tsx")).default(ctx),
}

export default plugin
