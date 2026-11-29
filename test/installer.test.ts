// The installer CLI against throwaway HOME / XDG_CONFIG_HOME / XDG_STATE_HOME directories.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CLI = path.join(ROOT, "bin", "opencode-goal.mjs")

function sandbox() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "opencode-goal-installer-")))
  const env = { ...process.env, HOME: path.join(dir, "home"), XDG_CONFIG_HOME: path.join(dir, "xdg"), XDG_STATE_HOME: path.join(dir, "state"), XDG_DATA_HOME: path.join(dir, "data") }
  mkdirSync(env.HOME, { recursive: true })
  const cfg = path.join(env.XDG_CONFIG_HOME, "opencode")
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env, cwd: dir, encoding: "utf8" })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8"))
  const write = (file: string, value: unknown) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value))
  }
  const backups = (d: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.includes(".bak.")) : [])
  const record = path.join(env.XDG_STATE_HOME, "opencode-goal", "installer-disabled-builtin.txt")
  const copy = path.join(env.XDG_DATA_HOME, "opencode-goal", "pkg")
  return { dir, env, cfg, run, read, write, backups, record, copy }
}

/** A folder that looks like the plugin (the ACE loader's package name). */
function loaderFolder(at: string) {
  mkdirSync(at, { recursive: true })
  writeFileSync(path.join(at, "package.json"), JSON.stringify({ name: "goal-plugin-loader" }))
  writeFileSync(path.join(at, "server.ts"), "")
  writeFileSync(path.join(at, "tui.ts"), "")
  return at
}

test("fresh install copies the package outside node_modules, registers it, turns off the built-in, is idempotent", () => {
  const s = sandbox()
  const r = s.run("install")
  assert.equal(r.code, 0, r.out)
  for (const f of ["package.json", "src/server.ts", "src/tui-v2.tsx", "bin/opencode-goal.mjs", "LICENSE"]) assert.ok(existsSync(path.join(s.copy, f)), f)
  assert.equal(existsSync(path.join(s.copy, "test")), false, "only the published files are copied")
  assert.equal(existsSync(path.join(s.copy, "node_modules")), false)
  assert.deepEqual(s.read(path.join(s.cfg, "opencode.json")), { plugin: [s.copy], plugins: ["-opencode.goal"] })
  assert.deepEqual(s.read(path.join(s.cfg, "tui.json")), { plugin: [s.copy] })
  assert.deepEqual(s.backups(s.cfg), [], "no backup for files that did not exist")
  assert.equal(readFileSync(s.record, "utf8").trim(), path.join(s.cfg, "opencode.json"))
  assert.equal(existsSync(path.join(s.env.HOME, ".config")), false, "XDG_CONFIG_HOME is honoured")

  const before = readFileSync(path.join(s.cfg, "opencode.json"), "utf8")
  const again = s.run("install")
  assert.equal(again.code, 0)
  assert.match(again.out, /already installed/)
  assert.equal(readFileSync(path.join(s.cfg, "opencode.json"), "utf8"), before)
  assert.deepEqual(s.backups(s.cfg), [])
})

test("existing entries stay, backups are written, a user's own -opencode.goal is not claimed", () => {
  const s = sandbox()
  s.write(path.join(s.cfg, "opencode.json"), { model: "x/y", plugin: ["@scope/other", ["./tuple", { a: 1 }]], plugins: ["-opencode.goal", "foo"] })
  s.write(path.join(s.cfg, "tui.json"), { theme: "t", plugin: ["./tui-other"] })
  assert.equal(s.run("install").code, 0)
  const oc = s.read(path.join(s.cfg, "opencode.json"))
  assert.equal(oc.model, "x/y")
  assert.deepEqual(oc.plugin, ["@scope/other", ["./tuple", { a: 1 }], s.copy])
  assert.deepEqual(oc.plugins, ["-opencode.goal", "foo"])
  assert.deepEqual(s.read(path.join(s.cfg, "tui.json")), { theme: "t", plugin: ["./tui-other", s.copy] })
  assert.equal(s.backups(s.cfg).length, 2)
  assert.equal(existsSync(s.record), false)
})

test("an entry of this plugin is replaced in place, keeping its options", () => {
  const s = sandbox()
  const loader = loaderFolder(path.join(s.dir, "loader"))
  s.write(path.join(s.cfg, "tui.json"), { plugin: ["a", ["@aron98/opencode-goal@0.1.0", { k: 1 }], "b"] })
  assert.equal(s.run("install", "--plugin", loader).code, 0)
  assert.deepEqual(s.read(path.join(s.cfg, "tui.json")).plugin, ["a", [loader, { k: 1 }], "b"])
  assert.deepEqual(s.read(path.join(s.cfg, "opencode.json")).plugin, [loader])
})

test("files with comments and non-list keys are refused before anything changes", () => {
  for (const bad of ['{ // comment\n"plugin": [] }', '{"plugin":"x"}', '{"plugins":{}}']) {
    const s = sandbox()
    s.write(path.join(s.cfg, "opencode.json"), bad)
    const r = s.run("install")
    assert.equal(r.code, 3, r.out)
    assert.match(r.out, /by hand/)
    assert.equal(readFileSync(path.join(s.cfg, "opencode.json"), "utf8"), bad)
    assert.equal(existsSync(path.join(s.cfg, "tui.json")), false)
  }
})

test("a --plugin folder that is not the plugin is refused", () => {
  const s = sandbox()
  mkdirSync(path.join(s.dir, "empty"))
  assert.equal(s.run("install", "--plugin", path.join(s.dir, "empty")).code, 3)
  assert.equal(existsSync(path.join(s.cfg, "opencode.json")), false)
})

test("project scope edits <project>/.opencode only", () => {
  const s = sandbox()
  const project = path.join(s.dir, "proj")
  const loader = loaderFolder(path.join(project, ".opencode", "plugins", "goal"))
  assert.equal(s.run("install", "--scope", "project", "--project", project, "--plugin", loader).code, 0)
  assert.deepEqual(s.read(path.join(project, ".opencode", "opencode.json")), { plugin: [loader], plugins: ["-opencode.goal"] })
  assert.deepEqual(s.read(path.join(project, ".opencode", "tui.json")), { plugin: [loader] })
  assert.equal(existsSync(path.join(s.cfg, "opencode.json")), false)
  const status = s.run("status", "--project", project)
  assert.match(status.out, /user scope .*not installed/)
  assert.match(status.out, /project scope .*goal in opencode.json/)
})

test("uninstall removes what install added, in both scopes, and nothing else", () => {
  const s = sandbox()
  const project = path.join(s.dir, "proj")
  s.write(path.join(s.cfg, "opencode.json"), { plugin: ["@scope/other"], plugins: ["foo"] })
  assert.equal(s.run("install").code, 0)
  const loader = loaderFolder(path.join(project, ".opencode", "plugins", "goal"))
  assert.equal(s.run("install", "--scope", "project", "--project", project, "--plugin", loader).code, 0)
  const r = s.run("uninstall", "--project", project)
  assert.equal(r.code, 0, r.out)
  assert.deepEqual(s.read(path.join(s.cfg, "opencode.json")), { plugin: ["@scope/other"], plugins: ["foo"] })
  assert.deepEqual(s.read(path.join(s.cfg, "tui.json")), { plugin: [] })
  assert.deepEqual(s.read(path.join(project, ".opencode", "opencode.json")), { plugin: [], plugins: [] })
  assert.equal(existsSync(s.record), false)
  assert.equal(existsSync(s.copy), false, "the package copy goes with the last registration")
  assert.match(s.run("uninstall").out, /nothing to uninstall/)
})

test("uninstall keeps a -opencode.goal the user wrote, and removes entries of deleted folders named with --also", () => {
  const s = sandbox()
  s.write(path.join(s.cfg, "opencode.json"), { plugins: ["-opencode.goal"], plugin: ["/gone/goal"] })
  assert.equal(s.run("install").code, 0)
  assert.equal(s.run("uninstall", "--scope", "user", "--also", "/gone/goal").code, 0)
  assert.deepEqual(s.read(path.join(s.cfg, "opencode.json")), { plugins: ["-opencode.goal"], plugin: [] })
})

test("the published package contains the installer", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"))
  assert.equal(pkg.bin["opencode-goal"], "bin/opencode-goal.mjs")
  assert.ok(pkg.files.includes("bin"))
  // The package root is a valid --plugin folder (src/server.ts, src/tui.ts).
  const s = sandbox()
  const copy = path.join(s.dir, "pkg")
  cpSync(path.join(ROOT, "src"), path.join(copy, "src"), { recursive: true })
  writeFileSync(path.join(copy, "package.json"), JSON.stringify({ name: "@aron98/opencode-goal" }))
  assert.equal(s.run("install", "--plugin", copy).code, 0)
  assert.deepEqual(s.read(path.join(s.cfg, "tui.json")).plugin, [copy])
})

test("an npm-spec entry from an earlier install is replaced by the copy", () => {
  const s = sandbox()
  s.write(path.join(s.cfg, "opencode.json"), { plugin: ["@aron98/opencode-goal"], plugins: ["-opencode.goal"] })
  s.write(path.join(s.cfg, "tui.json"), { plugin: ["@aron98/opencode-goal"] })
  assert.equal(s.run("install").code, 0)
  assert.deepEqual(s.read(path.join(s.cfg, "opencode.json")).plugin, [s.copy])
  assert.deepEqual(s.read(path.join(s.cfg, "tui.json")).plugin, [s.copy])
})

test("uninstalling one scope keeps the copy while another scope still uses it", () => {
  const s = sandbox()
  const project = path.join(s.dir, "proj")
  assert.equal(s.run("install").code, 0)
  assert.equal(s.run("install", "--scope", "project", "--project", project).code, 0)
  assert.equal(s.run("uninstall", "--scope", "project", "--project", project).code, 0)
  assert.ok(existsSync(path.join(s.copy, "package.json")), "user scope still registers the copy")
  assert.equal(s.run("uninstall", "--scope", "user", "--project", project).code, 0)
  assert.equal(existsSync(s.copy), false)
})

test("an explicit npm spec is still possible, with a note about the timer", () => {
  const s = sandbox()
  const r = s.run("install", "--plugin", "@aron98/opencode-goal")
  assert.equal(r.code, 0)
  assert.match(r.out, /npm cache/)
  assert.deepEqual(s.read(path.join(s.cfg, "tui.json")).plugin, ["@aron98/opencode-goal"])
  assert.equal(existsSync(s.copy), false)
})
