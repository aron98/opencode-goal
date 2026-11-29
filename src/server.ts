// opencode-goal server entry, one module for both OpenCode lines:
// - 1.x loads `server(input, options)` (it ignores `setup`);
// - 2.x loads `setup(ctx)` (it ignores `server`).
// Each adapter is imported on demand so a host never evaluates the other one's code.

import type { PluginInput } from "@opencode-ai/plugin"
import type { Plugin as V2Plugin } from "@opencode/plugin"

const plugin = {
  id: "opencode-goal",
  server: async (input: PluginInput) => (await import("./server-v1.ts")).default(input),
  setup: async (ctx: V2Plugin.Context) => (await import("./server-v2.ts")).default(ctx),
}

export default plugin
