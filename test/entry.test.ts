// The entry modules must satisfy both hosts' loaders without pulling in either host's runtime:
// - 1.x: default export { id, server } (server entry) / { id, tui } (TUI entry), never both server and tui;
// - 2.x: default export { id, setup }.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import server from "../src/server.ts"
import tui from "../src/tui.ts"

test("server entry serves both lines", () => {
  assert.equal(server.id, "opencode-goal")
  assert.equal(typeof server.server, "function")
  assert.equal(typeof server.setup, "function")
  assert.equal("tui" in server, false)
})

test("tui entry serves both lines", () => {
  assert.equal(tui.id, "opencode-goal")
  assert.equal(typeof tui.tui, "function")
  assert.equal(typeof tui.setup, "function")
  assert.equal("server" in tui, false)
})

test("package exports what both loaders look for", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  // 1.x reads ./server (or main) and ./tui; 2.x reads ./server, then ".", and ./tui.
  assert.equal(pkg.exports["./server"], "./src/server.ts")
  assert.equal(pkg.exports["."], "./src/server.ts")
  assert.equal(pkg.exports["./tui"], "./src/tui.ts")
  assert.equal(pkg.dependencies, undefined, "the plugin must not have runtime dependencies")
})
