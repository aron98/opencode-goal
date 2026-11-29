// Config edits for `opencode-goal install|uninstall`. Plain Node (>= 18), no dependencies, so it runs under npx and
// from an unpacked tarball alike.
//
// install, in the config directory of the scope (user: $XDG_CONFIG_HOME/opencode or ~/.config/opencode; project:
// <project>/.opencode):
//   opencode.json  "plugin":  the plugin entry      OpenCode 1 loads the server half; OpenCode 2 loads server and TUI
//   opencode.json  "plugins": "-opencode.goal"      OpenCode 2.2+: turns off the built-in /goal (1.x ignores the key)
//   tui.json       "plugin":  the plugin entry      OpenCode 1 loads the timer
// The plugin entry is a folder. By default install copies this package to <data>/opencode-goal/pkg ($XDG_DATA_HOME, else
// ~/.local/share) and registers that folder: OpenCode compiles a TUI plugin's TSX only outside node_modules (OpenCode
// 2.3 and older), so the copy OpenCode would install from npm into its cache could not show the timer. --plugin
// registers another folder (the ACE loader) or, explicitly, an npm spec.
//
// Merge-only: other entries stay; an entry of this plugin is replaced in place (options kept), never duplicated.
// Every changed file gets a timestamped <file>.bak.<time> first and is replaced atomically. A file that is not plain
// JSON, or a key that is not a list, is refused before anything changes. The files where install added
// "-opencode.goal" are recorded, so uninstall removes it only there.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const PACKAGE = "@aron98/opencode-goal"
export const DISABLE_BUILTIN = "-opencode.goal"
/** package.json names of folders that are this plugin: the package itself and the ACE loader. */
export const OUR_NAMES = new Set([PACKAGE, "goal-plugin-loader", "goal-plugin-files"])

export class Refused extends Error {}

/** @param {NodeJS.ProcessEnv} env */
export function userConfigDir(env = process.env) {
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), ".config")
  return path.join(base, "opencode")
}

/** @param {NodeJS.ProcessEnv} env */
export function recordFile(env = process.env) {
  const base = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state")
  return path.join(base, "opencode-goal", "installer-disabled-builtin.txt")
}

/** Where `install` copies the package (shared with the ACE installer, which downloads it there). */
export function packageCopyDir(env = process.env) {
  const base = env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), ".local", "share")
  return path.join(base, "opencode-goal", "pkg")
}

/** This package's root (bin/..). */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

/**
 * Copies this package (its published files) to `dest`, replacing an older copy only once the new one is complete.
 * Nothing to do when this package already runs from `dest`.
 */
export function copyPackage(/** @type {string} */ dest, /** @type {string} */ from = PACKAGE_ROOT) {
  const real = (/** @type {string} */ p) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p))
  if (real(from) === real(dest)) return false
  const pkg = JSON.parse(fs.readFileSync(path.join(from, "package.json"), "utf8"))
  const entries = ["package.json", ...(pkg.files ?? [])].filter((e) => fs.existsSync(path.join(from, e)))
  if (sameFiles(from, dest, entries)) return false
  const stage = `${dest}.new.${process.pid}`
  const old = `${dest}.old.${process.pid}`
  fs.rmSync(stage, { recursive: true, force: true })
  fs.mkdirSync(stage, { recursive: true })
  for (const entry of entries) fs.cpSync(path.join(from, entry), path.join(stage, entry), { recursive: true })
  if (fs.existsSync(dest)) fs.renameSync(dest, old)
  fs.renameSync(stage, dest)
  fs.rmSync(old, { recursive: true, force: true })
  return true
}

/** @param {"user"|"project"} scope @param {string} project @param {NodeJS.ProcessEnv} env */
export function configDir(scope, project = process.cwd(), env = process.env) {
  return scope === "user" ? userConfigDir(env) : path.join(path.resolve(project), ".opencode")
}

// ---------------------------------------------------------------------------------------------- one config file

/** A JSON config file loaded for editing. */
export class ConfigFile {
  /** @param {string} file */
  constructor(file) {
    this.file = file
    /** @type {string|null} */
    this.text = null
    try {
      this.text = fs.readFileSync(file, "utf8")
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error
    }
    /** @type {Record<string, unknown>} */
    this.json = {}
    if (this.text !== null && this.text.trim() !== "") {
      try {
        this.json = JSON.parse(this.text)
      } catch {
        throw new Refused(`${file} is not plain JSON (comments?). Make the change by hand, see the README.`)
      }
    }
    if (this.json === null || typeof this.json !== "object" || Array.isArray(this.json))
      throw new Refused(`${file} is not a JSON object.`)
    this.changed = false
  }

  /** @param {string} key @returns {unknown[]} */
  list(key) {
    const value = this.json[key]
    if (value === undefined) return []
    if (!Array.isArray(value)) throw new Refused(`"${key}" in ${this.file} is not a list. Make the change by hand, see the README.`)
    return value
  }

  /** @param {string} key @param {unknown[]} value */
  set(key, value) {
    this.json = { ...this.json, [key]: value }
    this.changed = true
  }

  /** @returns {string|undefined} the backup written, if any */
  save() {
    if (!this.changed) return undefined
    const exists = this.text !== null
    const target = exists ? fs.realpathSync(this.file) : this.file // a symlinked file is edited at its target
    let backup
    if (exists) {
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)
      backup = `${target}.bak.${stamp}`
      for (let n = 1; fs.existsSync(backup); n++) backup = `${target}.bak.${stamp}.${n}`
      fs.writeFileSync(backup, /** @type {string} */ (this.text))
    } else fs.mkdirSync(path.dirname(target), { recursive: true })
    const tmp = `${target}.tmp.${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(this.json, null, 2) + "\n")
    if (exists) fs.chmodSync(tmp, fs.statSync(target).mode & 0o7777)
    fs.renameSync(tmp, target)
    this.text = fs.readFileSync(target, "utf8")
    this.changed = false
    return backup
  }
}

// ---------------------------------------------------------------------------------------------- plugin entries

/** @param {unknown} entry @returns {string|undefined} */
const entryTarget = (entry) =>
  typeof entry === "string"
    ? entry
    : Array.isArray(entry)
      ? typeof entry[0] === "string" ? entry[0] : undefined
      : entry && typeof entry === "object" && typeof (/** @type {any} */ (entry).package) === "string"
        ? /** @type {any} */ (entry).package
        : undefined

const isPath = (/** @type {string} */ s) => s.startsWith("/") || s.startsWith("~") || s.startsWith(".") || /^[A-Za-z]:[\\/]/.test(s)

/** Absolute, symlink-resolved form of a path entry, relative paths taken from the config file's folder. */
export function normalize(/** @type {string} */ target, /** @type {string} */ file) {
  const abs = target.startsWith("~") ? path.join(os.homedir(), target.slice(1)) : path.resolve(path.dirname(file), target)
  try {
    return fs.realpathSync(abs)
  } catch {
    return abs
  }
}

/** Whether a plugin-list entry is this plugin: our npm package (any version), or a folder whose package.json is ours. */
export function isOurs(/** @type {unknown} */ entry, /** @type {string} */ file) {
  const target = entryTarget(entry)
  if (!target) return false
  if (!isPath(target)) return target === PACKAGE || target.startsWith(`${PACKAGE}@`)
  try {
    const name = JSON.parse(fs.readFileSync(path.join(normalize(target, file), "package.json"), "utf8")).name
    return OUR_NAMES.has(name)
  } catch {
    return false
  }
}

/** Two entries name the same plugin target (same npm package spec, or the same folder). */
function sameTarget(/** @type {unknown} */ a, /** @type {string} */ want, /** @type {string} */ file) {
  const target = entryTarget(a)
  if (!target) return false
  if (isPath(target) !== isPath(want)) return false
  return isPath(want) ? normalize(target, file) === normalize(want, file) : target === want
}

/**
 * Registers `want` in `key`: exactly one entry of this plugin remains, at the first such entry's place and with its
 * options, naming `want`. Returns what changed, or undefined.
 */
export function addPlugin(/** @type {ConfigFile} */ config, /** @type {string} */ key, /** @type {string} */ want) {
  const list = config.list(key)
  const ours = list.filter((e) => isOurs(e, config.file) || sameTarget(e, want, config.file))
  if (ours.length === 1 && sameTarget(ours[0], want, config.file)) return undefined
  const next = []
  let placed = false
  for (const entry of list) {
    if (!ours.includes(entry)) next.push(entry)
    else if (!placed) {
      placed = true
      next.push(Array.isArray(entry) ? [want, ...entry.slice(1)] : typeof entry === "object" ? { ...entry, package: want } : want)
    }
  }
  if (!placed) next.push(want)
  config.set(key, next)
  return ours.length ? "updated" : "added"
}

/** Removes every entry of this plugin from `key`, plus entries naming one of `also` (folders already deleted). */
export function removePlugin(/** @type {ConfigFile} */ config, /** @type {string} */ key, /** @type {string[]} */ also = []) {
  const list = config.list(key)
  const kept = list.filter((e) => !isOurs(e, config.file) && !also.some((a) => sameTarget(e, a, config.file)))
  if (kept.length === list.length) return false
  config.set(key, kept)
  return true
}

// ---------------------------------------------------------------------------------------------- install / uninstall

/**
 * @typedef {{ scope?: "user"|"project", project?: string, plugin?: string, env?: NodeJS.ProcessEnv,
 *   log?: (line: string) => void }} Options
 */

/** Whether `dest` holds exactly the files of `entries` under `from` (byte for byte, nothing extra). */
function sameFiles(/** @type {string} */ from, /** @type {string} */ dest, /** @type {string[]} */ entries) {
  const list = (/** @type {string} */ root) =>
    entries
      .flatMap((e) => {
        const p = path.join(root, e)
        if (!fs.existsSync(p)) return []
        if (!fs.statSync(p).isDirectory()) return [e]
        return fs.readdirSync(p, { recursive: true, withFileTypes: true })
          .filter((d) => d.isFile())
          .map((d) => path.relative(root, path.join(d.parentPath ?? d.path, d.name)))
      })
      .sort()
  if (!fs.existsSync(dest)) return false
  const a = list(from)
  const b = list(dest)
  return a.length === b.length && a.every((f, i) => f === b[i] && fs.readFileSync(path.join(from, f)).equals(fs.readFileSync(path.join(dest, f))))
}

/** Resolves the plugin entry: an absolute folder for a path, the string itself for an npm spec. */
export function pluginEntry(/** @type {string} */ plugin) {
  if (!isPath(plugin)) return plugin
  const abs = path.resolve(plugin.startsWith("~") ? path.join(os.homedir(), plugin.slice(1)) : plugin)
  for (const entry of ["server.ts", "tui.ts"]) {
    if (!fs.existsSync(path.join(abs, entry)) && !fs.existsSync(path.join(abs, "src", entry)))
      throw new Refused(`${abs} does not look like the plugin (no ${entry}).`)
  }
  return abs
}

/** @param {Options} options */
export function install(options = {}) {
  const env = options.env ?? process.env
  const log = options.log ?? console.log
  const scope = options.scope ?? "user"
  const dir = configDir(scope, options.project, env)
  // Load (and so validate) every file before writing anything, the package copy included.
  const opencode = new ConfigFile(path.join(dir, "opencode.json"))
  const tui = new ConfigFile(path.join(dir, "tui.json"))
  opencode.list("plugin"), opencode.list("plugins"), tui.list("plugin")

  const changes = []
  let entry
  if (options.plugin) entry = pluginEntry(options.plugin)
  else {
    entry = packageCopyDir(env)
    if (copyPackage(entry)) changes.push(`copied ${PACKAGE}@${packageVersion()} to ${entry}`)
  }
  if (!isPath(entry))
    log(`note: OpenCode installs ${entry} into its npm cache, where OpenCode 2.3 and older cannot load the TUI half (the timer); install without --plugin to avoid that`)
  const a = addPlugin(opencode, "plugin", entry)
  if (a) changes.push(`${a} the plugin in ${opencode.file} ("plugin")`)
  const disables = opencode.list("plugins")
  let disabled = false
  if (!disables.includes(DISABLE_BUILTIN)) {
    opencode.set("plugins", [...disables, DISABLE_BUILTIN])
    disabled = true
    changes.push(`added "${DISABLE_BUILTIN}" to ${opencode.file} ("plugins"): the built-in /goal of OpenCode 2 is off`)
  }
  const t = addPlugin(tui, "plugin", entry)
  if (t) changes.push(`${t} the plugin in ${tui.file} ("plugin")`)

  for (const config of [opencode, tui]) {
    const backup = config.save()
    if (backup) log(`backup ${backup}`)
  }
  if (disabled) addRecord(env, opencode.file)
  for (const line of changes) log(line)
  if (!changes.length) log(`already installed (${scope} scope, ${dir})`)
  return { scope, dir, entry, changed: changes.length > 0 }
}

function packageVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "package.json"), "utf8")).version
  } catch {
    return "?"
  }
}

/** @param {Options & { scope?: "user"|"project"|"all", also?: string[] }} options */
export function uninstall(options = {}) {
  const env = options.env ?? process.env
  const log = options.log ?? console.log
  const scopes = options.scope === "all" || !options.scope ? ["user", "project"] : [options.scope]
  const dirs = [...new Set(scopes.map((s) => configDir(/** @type {any} */ (s), options.project, env)))]
  const files = dirs.flatMap((d) => [path.join(d, "opencode.json"), path.join(d, "tui.json")])
  const configs = files.filter((f) => fs.existsSync(f)).map((f) => new ConfigFile(f))
  for (const c of configs) c.list("plugin"), c.list("plugins")
  const recorded = readRecord(env)

  let changed = false
  for (const config of configs) {
    if (removePlugin(config, "plugin", options.also ?? [])) {
      log(`removed the plugin from ${config.file} ("plugin")`)
      changed = true
    }
    const real = realOrSelf(config.file)
    if (path.basename(config.file) === "opencode.json" && recorded.includes(real)) {
      const list = config.list("plugins")
      if (list.includes(DISABLE_BUILTIN)) {
        config.set("plugins", list.filter((e) => e !== DISABLE_BUILTIN))
        log(`removed "${DISABLE_BUILTIN}" from ${config.file} ("plugins"): the built-in /goal of OpenCode 2 is back`)
        changed = true
      }
    }
    const backup = config.save()
    if (backup) log(`backup ${backup}`)
  }
  writeRecord(env, recorded.filter((f) => !configs.some((c) => realOrSelf(c.file) === f)))
  // The package copy goes once no scope registers this plugin any more (the ACE loader also loads it from there).
  const copy = packageCopyDir(env)
  const stillUsed = [configDir("user", options.project, env), configDir("project", options.project, env)].some((d) => registered(d).length > 0)
  if (!stillUsed && fs.existsSync(path.join(copy, "package.json")) && realOrSelf(PACKAGE_ROOT) !== realOrSelf(copy)) {
    fs.rmSync(copy, { recursive: true, force: true })
    log(`removed ${copy}`)
    changed = true
  }
  if (!changed) log("nothing to uninstall")
  return { changed }
}

/** Plugin entries and folders of this plugin registered in a scope (for the ACE scripts and `status`). */
export function registered(/** @type {string} */ dir) {
  const out = []
  for (const name of ["opencode.json", "tui.json"]) {
    const file = path.join(dir, name)
    if (!fs.existsSync(file)) continue
    let config
    try {
      config = new ConfigFile(file)
    } catch {
      continue
    }
    for (const entry of config.json.plugin instanceof Array ? config.json.plugin : []) {
      if (!isOurs(entry, file)) continue
      const target = /** @type {string} */ (entryTarget(entry))
      out.push({ file, entry: isPath(target) ? normalize(target, file) : target })
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------- record

const realOrSelf = (/** @type {string} */ f) => {
  try {
    return fs.realpathSync(f)
  } catch {
    return path.resolve(f)
  }
}

function readRecord(/** @type {NodeJS.ProcessEnv} */ env) {
  try {
    return fs.readFileSync(recordFile(env), "utf8").split("\n").filter(Boolean)
  } catch {
    return []
  }
}

function writeRecord(/** @type {NodeJS.ProcessEnv} */ env, /** @type {string[]} */ lines) {
  const file = recordFile(env)
  if (!lines.length) return fs.rmSync(file, { force: true })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lines.join("\n") + "\n")
}

function addRecord(/** @type {NodeJS.ProcessEnv} */ env, /** @type {string} */ file) {
  const lines = readRecord(env)
  const real = realOrSelf(file)
  if (!lines.includes(real)) writeRecord(env, [...lines, real])
}
