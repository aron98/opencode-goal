#!/usr/bin/env node
// opencode-goal install|uninstall|status: registers the plugin in OpenCode's config (1.x and 2.x). See installer.mjs.

import path from "node:path"
import { Refused, configDir, install, registered, uninstall } from "./installer.mjs"

const USAGE = `Usage:
  opencode-goal install   [--scope user|project] [--project <dir>] [--plugin <folder or npm spec>]
  opencode-goal uninstall [--scope user|project|all] [--project <dir>] [--also <folder>]...
  opencode-goal status    [--project <dir>]

install registers the plugin in opencode.json ("plugin", plus "-opencode.goal" in "plugins" to turn off OpenCode 2's
built-in /goal) and tui.json ("plugin", the OpenCode 1 timer). The default scope is user (~/.config/opencode); project
means <project>/.opencode. Without --plugin the package is copied to ~/.local/share/opencode-goal/pkg and that folder is
registered (run it again with @latest to update). Changed files get a timestamped .bak; files with comments are refused
untouched. Restart OpenCode afterwards.`

function parse(argv) {
  const [command, ...rest] = argv
  /** @type {Record<string, any>} */
  const options = { also: [] }
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]
    const value = rest[i + 1]
    if (flag === "-h" || flag === "--help") return { command: "help", options }
    if (!["--scope", "--project", "--plugin", "--also"].includes(flag) || value === undefined)
      throw new Refused(`unexpected argument: ${flag}\n\n${USAGE}`)
    i++
    if (flag === "--also") options.also.push(value)
    else options[flag.slice(2)] = value
  }
  return { command, options }
}

function main() {
  const { command, options } = parse(process.argv.slice(2))
  const log = (/** @type {string} */ line) => console.log(`opencode-goal: ${line}`)
  if (command === "install") {
    if (options.scope && !["user", "project"].includes(options.scope)) throw new Refused(`--scope must be user or project`)
    const result = install({ ...options, log })
    if (result.changed) log("restart OpenCode, then: /goal <condition>   (/goal shows the status, /goal clear stops it)")
  } else if (command === "uninstall") {
    if (options.scope && !["user", "project", "all"].includes(options.scope)) throw new Refused(`--scope must be user, project or all`)
    const result = uninstall({ ...options, log })
    if (result.changed) log("restart OpenCode")
  } else if (command === "status") {
    for (const scope of /** @type {const} */ (["user", "project"])) {
      const dir = configDir(scope, options.project)
      const found = registered(dir)
      log(`${scope} scope (${dir}): ${found.length ? found.map((f) => `${f.entry} in ${path.basename(f.file)}`).join(", ") : "not installed"}`)
    }
  } else if (command === "help" || command === undefined) console.log(USAGE)
  else throw new Refused(`unknown command: ${command}\n\n${USAGE}`)
}

try {
  main()
} catch (error) {
  if (error instanceof Refused) {
    console.error(`opencode-goal: ${error.message}`)
    process.exit(3)
  }
  throw error
}
