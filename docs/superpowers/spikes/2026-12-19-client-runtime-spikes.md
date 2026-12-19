# Phase 0 client runtime capability spikes

Date: 2026-12-19
Scope: Task 1 — installed client versions/help text, Claude plugin/mod skeleton
validation and runtime probe, Codex plugin layout and isolated headless invocation,
and `hooks/turn.sh` environment/path assumptions.

No real models or network requests were called. All skeleton work was done in
temporary directories outside the repository. This document is the only repository
change for this task.

## Installed tools

- `claude`: `2.1.332 (Claude Code)` (`/Users/dmazlum/.local/bin/claude` ->
  `/Users/dmazlum/.local/share/claude/versions/2.1.332`)
- `codex`: `codex-cli 0.179.0` (`/Users/dmazlum/.local/bin/codex` ->
  `/Users/dmazlum/.codex/packages/standalone/current/bin/codex`)
- `sh`: `/bin/sh`
- Temporary spike root used below:
  `/private/var/folders/4f/lkpxd56x6hld7z51n37_7fw00000gn/T/opencode/walkthrough-spikes`

---

## Step 1: Installed client versions and help text

All Step 1 commands exited `0`.

### `claude --version`

```text
2.1.332 (Claude Code)
```

### `claude plugin --help`

```text
Usage: claude plugin|plugins [options] [command]

Manage Claude Code plugins

Options:
  -h, --help                            Display help for command

Commands:
  configure [options] <plugin>          Show a plugin's options and which are
                                        unset, or save values from stdin with
                                        --values-stdin
  details [options] <name>              Show a plugin's component inventory and
                                        projected token cost
  disable [options] [plugin]            Disable an enabled plugin
  enable [options] <plugin>             Enable a disabled plugin
  eval [options] [target]               Run eval cases (<eval dir>/**/case.yaml
                                        or prompt.md + graders/*.md; the eval
                                        dir is evals/ unless --eval-dir or the
                                        manifest says otherwise) against a
                                        plugin and report scored results. Target
                                        is a path, a plugin name, or a
                                        `plugin@marketplace` id — installed and
                                        skills-dir plugins both resolve (and add
                                        a no-plugin baseline arm). It loads the
                                        plugin and runs its eval suite (prompts,
                                        graders; scaffold scripts and real MCP
                                        servers only when you opt in) on your
                                        machine, as you: only evaluate plugins
                                        you trust — the run's sandboxing limits
                                        what a malicious plugin can reach but is
                                        not a guarantee, and a bundled suite
                                        passing is not a security vetting. The
                                        first run in an untrusted plugin
                                        directory asks you to confirm
                                        (--trust-plugin answers for CI)
  help [command]                        display help for command
  init|new [options] <name>             Scaffold a new plugin at
                                        ~/.claude/skills/<name>/ (auto-loads
                                        next session as <name>@skills-dir)
  install|i [options] <plugin>          Install a plugin from available
                                        marketplaces (use plugin@marketplace for
                                        specific marketplace)
  list [options]                        List installed plugins
  marketplace                           Manage Claude Code marketplaces
  prune|autoremove [options]            Remove auto-installed dependencies that
                                        are no longer needed
  restore-set-aside [options] <plugin>  Give a plugin id back the options and
                                        secrets set aside when a marketplace
                                        your organization declares replaced
                                        another source
  tag [options] [path]                  Create a {name}--v{version} git tag for
                                        a plugin release, validating that
                                        plugin.json and any enclosing
                                        marketplace entry agree
  test [dir]                            Run a mod's tests
  uninstall|remove [options] <plugin>   Uninstall an installed plugin
  update [options] <plugin>             Update a plugin to the latest version
                                        (restart required to apply)
  validate [options] <path>             Validate a plugin or marketplace
                                        manifest, or the skills, agents, and
                                        commands in a directory
```

### `claude plugin validate --help`

```text
Usage: claude plugin validate [options] <path>

Validate a plugin or marketplace manifest, or the skills, agents, and commands
in a directory

Options:
  -h, --help        Display help for command
  --json            Output the validation report as JSON (same exit codes)
  --profile <name>  Also exit 1 when the plugin directory (the catalog that
                    plugins are submitted to) would refuse a submission of the
                    plugin on a check this command runs, such as a missing
                    README, or when such a check could not be made: plugin.json
                    lists more than 16 files for MCP servers or for hooks (16 of
                    each are checked), or an MCP or hooks file is one these
                    checks cannot use, such as one that is not valid JSON. With
                    --strict, also fail on its warnings. The directory runs more
                    checks. (choices: "directory")
  --strict          Treat warnings as errors (exit 1). Use in CI to fail on
                    unrecognized fields, missing metadata, and other issues that
                    the runtime tolerates.
```

### `codex --version`

```text
codex-cli 0.179.0
```

### `codex plugin --help`

```text
Manage Codex plugins

Usage: codex plugin [OPTIONS] <COMMAND>

Commands:
  add          Install a plugin from a configured or remote marketplace
  list         List plugins available from configured and remote marketplaces
  marketplace  Add, list, upgrade, or remove configured plugin marketplaces
  remove       Uninstall a plugin and remove its local cache
  help         Print this message or the help of the given subcommand(s)

Options:
  -c, --config <key=value>
          Deprecated. Override a legacy configuration key.
          
          Prefer a dedicated flag or set the key in `config.toml`. Use dotted paths for nested keys.
          Values are parsed as TOML or, if parsing fails, as literal strings.

      --enable <FEATURE>
          Enable a feature (repeatable)

      --disable <FEATURE>
          Disable a feature (repeatable)

  -h, --help
          Print help (see a summary with '-h')
```

### `codex plugin marketplace --help`

```text
Add, list, upgrade, or remove configured plugin marketplaces

Usage: codex plugin marketplace [OPTIONS] <COMMAND>

Commands:
  add      Add a local or Git marketplace to the configured marketplace sources
  list     List plugin marketplaces Codex is currently considering and their roots
  upgrade  Refresh configured Git marketplace snapshots
  remove   Remove a configured marketplace source by name
  help     Print this message or the help of the given subcommand(s)

Options:
  -c, --config <key=value>
          Deprecated. Override a legacy configuration key.
          
          Prefer a dedicated flag or set the key in `config.toml`. Use dotted paths for nested keys.
          Values are parsed as TOML or, if parsing fails, as literal strings.

      --enable <FEATURE>
          Enable a feature (repeatable)

      --disable <FEATURE>
          Disable a feature (repeatable)

  -h, --help
          Print help (see a summary with '-h')
```

### `codex exec --help`

```text
Run Codex non-interactively

Usage: codex exec [OPTIONS] [PROMPT]
       codex exec [OPTIONS] <COMMAND> [ARGS]

Commands:
  resume  Resume a previous session by id or pick the most recent with --last
  fork    Fork a previous session by id into a new session
  review  Run a code review against the current repository
  help    Print this message or the help of the given subcommand(s)

Arguments:
  [PROMPT]
          Initial instructions for the agent. If not provided as an argument (or if `-` is used),
          instructions are read from stdin. If stdin is piped and a prompt is also provided, stdin
          is appended as a `<stdin>` block

Options:
  -c, --config <key=value>
          Deprecated. Override a legacy configuration key.
          
          Prefer a dedicated flag or set the key in `config.toml`. Use dotted paths for nested keys.
          Values are parsed as TOML or, if parsing fails, as literal strings.

      --subagents
          Enable subagent tools by default for a new local thread.
          
          With models that use the legacy tool selection, features.multi_agent=false can keep the
          tools disabled.

      --enable <FEATURE>
          Enable a feature (repeatable)

      --no-subagents
          Disable subagent tools by default for a new local thread.
          
          The thread can retain this choice on resume and fork. Enabling features.multi_agent_v2
          takes precedence over this preference.

      --disable <FEATURE>
          Disable a feature (repeatable)

      --cloud
          Open the session on Codex Cloud

      --env <ENV_ID>
          Use this saved Cloud environment when starting a thread with --cloud

      --remote <ADDR>
          Connect to an existing app server. Explicit --model and -c model_reasoning_effort
          overrides update the remote thread for this turn and subsequent turns; omitted settings
          are inherited from the server

      --remote-auth-token-env <ENV_VAR>
          Environment variable containing the remote WebSocket bearer token

      --strict-config
          Error out when config.toml contains fields that are not recognized by this version of
          Codex

  -i, --image <FILE>...
          Optional image(s) to attach to the initial prompt

  -m, --model <MODEL>
          Model the agent should use

      --oss
          Use open-source provider

      --local-provider <OSS_PROVIDER>
          Specify which local provider to use (lmstudio or ollama). If not specified with --oss,
          will use config default or show selection

  -p, --profile <CONFIG_PROFILE_V2>
          Layer $CODEX_HOME/<name>.config.toml on top of the base user config

  -s, --sandbox <SANDBOX_MODE>
          Select the sandbox policy to use when executing model-generated shell commands
          
          [possible values: read-only, workspace-write, danger-full-access]

      --approve-for-me
          Route approval requests through automatic review using the workspace-write sandbox

      --dangerously-bypass-approvals-and-sandbox
          Skip all confirmation prompts and execute commands without sandboxing. EXTREMELY
          DANGEROUS. Intended solely for running in environments that are externally sandboxed

      --dangerously-bypass-hook-trust
          Run enabled hooks without requiring persisted hook trust for this invocation. DANGEROUS.
          Intended only for automation that already vets hook sources

  -C, --cd <DIR>
          Tell the agent to use the specified directory as its working root

      --worktree
          Run the session in a new managed Git worktree

      --add-dir <DIR>
          Additional directories that should be writable alongside the primary workspace

      --thread-source <SOURCE>
          Source classification for newly created or forked threads

      --cyber-access-program <PROGRAM>
          Request an experimental Cyber access program for this turn (OpenAI provider only). Omit to
          use server defaults. Not supported with review; fork requires a prompt
          
          [possible values: standard, daybreak_blue, daybreak_red]

      --skip-git-repo-check
          Allow running Codex outside a Git repository

      --trust
          Save trust for this project and future chats, including MCP commands outside the sandbox.
          Persists even with --ephemeral. Does not override an explicitly untrusted project

      --ephemeral
          Run without persisting session files to disk

      --ignore-user-config
          Do not load `$CODEX_HOME/config.toml`; auth still uses `CODEX_HOME`

      --ignore-rules
          Do not load user or project execpolicy `.rules` files

      --output-schema <FILE>
          Path to a JSON Schema file describing the model's final response shape. Not supported with
          review

      --color <COLOR>
          Specifies color settings for use in the output
          
          [default: auto]
          [possible values: always, never, auto]

      --json
          Print events to stdout as JSONL

  -o, --output-last-message <FILE>
          Specifies file where the last message from the agent should be written

  -h, --help
          Print help (see a summary with '-h')

  -V, --version
          Print version
```

---

## Step 2: Claude temp mod/plugin skeleton

### Skeleton created (outside the repository)

`<tmp>/claude-mod/.claude-plugin/plugin.json`:

```json
{
  "name": "walkthrough-spike",
  "version": "0.0.1",
  "description": "Minimal Claude Code mod skeleton for the Walkthrough Phase 0 runtime spike.",
  "author": { "name": "Walkthrough Spike" },
  "license": "MIT"
}
```

`<tmp>/claude-mod/hooks/hooks.json`:

```json
{
  "description": "Walkthrough spike function hooks",
  "modules": ["./register.js"]
}
```

`<tmp>/claude-mod/hooks/register.js`:

```js
export function register(on) {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'walkthrough',
      description: 'Open the walkthrough spike pane',
    })
    return next(e)
  })

  on('command.run', { command: 'walkthrough' }, async ($, e) => {
    await $.ui.open({ id: 'walkthrough', title: 'Walkthrough' })
    return { text: 'Walkthrough pane opened.' }
  })

  on('ui.render', { component: 'Pane' }, ($, e, next) => {
    if (e.requestId !== 'walkthrough') {
      return next(e)
    }
    return {
      type: 'Box',
      props: { flexDirection: 'column' },
      children: [{ type: 'Text', props: {}, children: ['Walkthrough spike pane'] }],
    }
  })
}
```

`<tmp>/claude-mod/commands/walkthrough.md`:

```markdown
---
description: Open the Walkthrough spike pane
---

Open the Walkthrough spike pane.
```

### `claude plugin validate /private/var/folders/4f/lkpxd56x6hld7z51n37_7fw00000gn/T/opencode/walkthrough-spikes/claude-mod`

Exit `0`:

```text
Validating plugin manifest: /private/var/folders/4f/lkpxd56x6hld7z51n37_7fw00000gn/T/opencode/walkthrough-spikes/claude-mod/.claude-plugin/plugin.json

Validating hooks: /private/var/folders/4f/lkpxd56x6hld7z51n37_7fw00000gn/T/opencode/walkthrough-spikes/claude-mod/hooks/hooks.json

  ❯ ./register.js hooks: session.start, command.run{command=walkthrough}, ui.render{component=Pane} (default matcher key: plugin)
  ❯ ./register.js answers its own command: command.run{command=walkthrough}
  ❯ ./register.js calls: $.command.register, $.ui.open

Provides:

  ❯ modules: hooks/register.js
  ❯ commands: walkthrough-spike:walkthrough

Hosts not read for: commands (1)

Plugin directory checks for /private/var/folders/4f/lkpxd56x6hld7z51n37_7fw00000gn/T/opencode/walkthrough-spikes/claude-mod. The plugin directory is the catalog that plugins are submitted to; this is a subset of what it runs.

✘ Found 1 problem the plugin directory refuses a submission for:

  ❯ README.md: README missing (README_MISSING). This plugin has no README.md. People who install it and the directory's automated review read the README to learn what it does; the first line of a README in the plugin folder also stands in as the listing summary when plugin.json has no description.
    Fix: Add a README.md to the plugin folder describing what the plugin does, how to use it, and any setup it needs, in at least 40 words. A README at the repository root also counts for a plugin in a sub-folder.

⚠ Found 1 plugin directory warning:

  ❯ .claude-plugin/plugin.json icon: No icon (ICON_MISSING). No icon found in the plugin. The validator looked for `icon` in plugin.json and for a file at .claude-plugin/icon.png or .svg, assets/icon.png or .svg, or a similar path.
    Fix: Add a square PNG to the plugin folder at .claude-plugin/icon.png, or set `icon` in plugin.json to the path of a square PNG or JPEG in the plugin: 512 to 2048 px on each side, under 2 MB. SVG and WebP are not accepted. That file may become the listing icon only once: the first time the plugin is saved or submitted in the developer portal. Adding or changing it later does not change the icon.

About these checks:

  ❯ hooks/hooks.json names a hooks module (a code file listed under `modules`). The plugin directory has rules of its own for such code, and these checks apply none of them, so passing here does not mean the directory accepts the plugin. The developer portal's own validation applies those rules.

These plugin directory checks do not change the result below. To fail on problems the directory refuses a submission for, run this command with --profile directory.

The directory also runs a safety scan and a policy review that this command does not.

✔ Validation passed
```

`claude plugin validate --json <tmp>/claude-mod` also exited `0` with `"success": true`, parsed `hooks/register.js` with events `session.start`, `command.run`, `ui.render`, calls `command.register`, `ui.open`, and `provides.commands` containing `walkthrough-spike:walkthrough`. The directory-profile findings (`README_MISSING`, `ICON_MISSING`) did not fail default `validate`; `--profile directory` would fail on `README_MISSING` per its help.

### Manifest / mod registration API observed

From the validation output and from locally installed official example plugins
(`~/.claude/plugins/marketplaces/claude-plugins-official/plugins/theme-examples` and
`.../code-modernization`):

- Plugin manifest: `.claude-plugin/plugin.json` with `name`, `version`, `description`,
  `author`, `license` (optional fields include `types`, `userConfig`, etc.).
- Function-hook modules are declared in `hooks/hooks.json` under `modules`:
  `{ "modules": ["./register.js"] }`. `hooks/register.js` exports `register(on)`.
  Official examples use `export const register: Register = on => ...` in
  `hooks/register.tsx` (theme-examples) and `export function register(on: On, raw: PluginOptions)`
  in `hooks/register.ts` (code-modernization); plain `.js` with `export function register(on)`
  validated and ran in the test engine.
- `on(event, [matcher], handler)` registers hooks. Matchers are objects such as
  `{ command: 'walkthrough' }` or `{ component: 'Pane' }`; handlers receive
  `($, event, next)` and pass through with `return next(e)`.
- Commands can be static markdown under `commands/<name>.md` (recognized by validate as
  `walkthrough-spike:walkthrough`) and/or registered dynamically in `session.start` via
  `$.command.register({ name, description, argumentHint?, immediate? })`. The spike used both.
- Draw-pane handler: `on('ui.render', { component: 'Pane' }, ...)`, opened with
  `$.ui.open({ id, title, focus?, ... })`. Official code-modernization examples also use
  render sites `PromptHint` and `AbovePrompt` and `$.ui.close`, `$.ui.invalidate('ui.render')`,
  `$.ui.resolve(e)` (element table with `Box`, `Text`, `Button`, `Code`, `Input`, `Select`,
  `Raster` where supported), `$.ui.blit`, `$.ui.status`, `$.ui.toast`, `$.ui.log`. Other
  engine nouns observed in those examples: `$.fs.*`, `$.store.*`, `$.prompt.fill/submit`,
  `$.clock.after/every/now`, `$.env.get`, `$.session.*`, `$.turn.abort`.
- Official code-modernization docs state function hooks are early access and **off by
  default**, enabled with `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 claude`; pane/band drawing is
  documented for the terminal surface (pane opens under fullscreen layout on a wide enough
  terminal, otherwise an `AbovePrompt` band). Installed Claude Code is `2.1.332`.

### Runtime probe in `claude plugin test`

`claude plugin test` runs `*.test.ts` in a child of the Claude binary described by its help as
"an environment like the one the mod's hooks run in."

First probe attempts (recorded exact errors):

- Static `import { readFileSync } from 'node:fs'` in a test/module file:

```text
probe.test.ts:
(fail) the file did not load
  probe.test.ts: cannot import "node:fs" (from probe.test.ts): a hooks module imports its own files by relative path and "claude-code", nothing else

 0 pass
 1 fail
Ran 1 test across 1 file. [0.14s]
EXIT=1
```

- Dynamic `await import('node:fs')`:

```text
probe.test.ts:
(fail) the file did not load
  probe.test.ts: /private/var/folders/4f/lkpxd56x6hld7z51n37_7fw00000gn/T/opencode/walkthrough-spikes/claude-mod/probe.test.ts, compiled line 14 `const fs = await import("node:fs");`: a dynamic import(); a hooks module imports its own files with an import declaration, as in import { name } from "./file.js"; $ is always spelled $.noun.event(...) at the call site, on is always on("<event>", hook), and next.to always next.to(e, "<tier>")

 0 pass
 1 fail
Ran 1 test across 1 file. [0.14s]
EXIT=1
```

Successful globals probe (`probe.test.ts`, no `node:*` imports) with
`CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 claude plugin test <tmp>/claude-mod`:

```text
RUNTIME_PROBE={"hasProcess":false,"processInfo":{"type":"undefined"},"buffer":"undefined","setTimeout":"function","clearTimeout":"function","setInterval":"function","setImmediate":"undefined","fetch":"undefined","requireType":"function","consoleType":"object","URLType":"function","TextEncoderType":"function"}

probe.test.ts:
(pass) probe runtime globals [2.06ms]

 1 pass
 0 fail
Ran 1 test across 1 file. [0.13s]
EXIT=0
```

Findings:

- Global `process` is **not available** (`typeof process === "undefined"`); `Buffer`, `fetch`
  and `setImmediate` are also undefined. `setTimeout`, `clearTimeout`, `setInterval`,
  `console`, `URL`, `TextEncoder` are available. (`require` measured as a function in the
  test file, but hooks modules are ESM and node built-ins are rejected.)
- Node built-in imports (`node:fs`, etc.) are **rejected** by the hooks/module loader; only
  relative imports and `claude-code` (plus `claude-code/testing` in tests) are allowed.
  Mods must use injected `$` APIs (`$.fs`, `$.store`, `$.clock`, `$.env`, etc.) instead of
  Node built-ins or `process`. This matches official examples, which avoid Node APIs.
- A draw test (`draw.test.ts`) ran the skeleton mod loaded from `hooks/hooks.json` in the
  test engine: `session.start` called `$.command.register`, `command.run` called `$.ui.open`,
  and `ui.render` `{ component: 'Pane' }` returned a tree. Exact output:

```text
SPIKE_RESULT={"commands":["walkthrough"],"opened":[{"id":"walkthrough","title":"Walkthrough"}],"answer":{"text":"Walkthrough pane opened."},"tree":{"type":"Box","props":{"flexDirection":"column"},"children":[{"type":"Text","props":{},"children":["Walkthrough spike pane"]}],"part":{"plugin":"walkthrough-spike"}}}

draw.test.ts:
(pass) minimal walkthrough mod registers and draws in the test engine [28.83ms]

probe.test.ts:
(pass) probe runtime globals [2.06ms]

 2 pass
 0 fail
Ran 2 tests across 2 files. [0.18s]
EXIT=0
```

### Terminal CLI and `claude -p` drawing status

- **Test engine only:** the draw test above proves the module loads, registers `/walkthrough`,
  opens a pane, and returns a `Pane` render tree under the simulated terminal test engine.
- **Live interactive terminal CLI: not verified.** Would require launching a real interactive
  Claude session/model (out of scope for this no-model spike). Missing verification command:
  `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 claude --plugin-dir <tmp>/claude-mod` then run
  `/walkthrough` in the terminal (and confirm pane draw/fullscreen/width behavior).
- **`claude -p` (print/headless): not verified.** Documented API targets interactive terminal
  surfaces (`surface: 'terminal'`, `Pane`/`AbovePrompt`/`PromptHint` render sites), while
  `claude -p` prints a response and exits; the design spec explicitly requires a bundled
  CLI/skill fallback when the mod cannot draw (headless/older/cloud sessions). Missing
  verification command: `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 claude -p --plugin-dir <tmp>/claude-mod --output-format text "<prompt>"`
  (with no real model invocation in this spike), confirming whether any mod render hook is
  called and that the fallback path works. No live `claude -p` drawing was assumed.

---

## Step 3: Codex plugin layout and isolated headless invocation

### Skeleton created (outside the repository)

`<tmp>/codex-plugin/.codex-plugin/plugin.json`:

```json
{
  "name": "walkthrough-spike",
  "version": "0.0.1",
  "description": "Minimal Codex plugin skeleton for the Walkthrough Phase 0 runtime spike.",
  "author": { "name": "Walkthrough Spike" },
  "license": "MIT"
}
```

`<tmp>/codex-plugin/skills/walkthrough/SKILL.md`:

```markdown
---
name: walkthrough
description: Spike skill for the Walkthrough Codex plugin layout. Use when asked for a walkthrough.
---

# Walkthrough spike skill

This is a minimal skill skeleton used only to verify plugin layout.
```

### Validation commands

There is no `validate` subcommand in `codex plugin` 0.179.0:

- `codex plugin validate <tmp>/codex-plugin`:
  `unavailable (command: codex plugin validate <tempdir>)` — exit `2`:

```text
error: unrecognized subcommand 'validate'

  tip: a similar subcommand exists: 'list'

Usage: codex plugin [OPTIONS] <COMMAND>

For more information, try '--help'.
```

- `codex plugin marketplace validate <tmp>/codex-plugin`:
  `unavailable (command: codex plugin marketplace validate <tempdir>)` — exit `2`:

```text
error: unrecognized subcommand 'validate'

  tip: a similar subcommand exists: 'list'

Usage: codex plugin marketplace [OPTIONS] <COMMAND>

For more information, try '--help'.
```

Available help commands were run: `codex plugin --help` and `codex plugin marketplace --help`
(recorded in Step 1), plus `codex plugin marketplace add --help` (records local path,
`owner/repo`, HTTPS/SSH Git URL sources, `--ref`, `--sparse`, `--json`), `codex plugin add --help`
and `codex plugin list --help` (both exit `0`).

### Accepted layout observed locally

No Codex validator exists to run on the temp skeleton, so layout findings are from
locally installed Codex marketplace/plugin examples and binary strings (not a live
install test):

- Plugin manifest location accepted: `.codex-plugin/plugin.json` (binary strings also list
  `.claude-plugin/plugin.json` and `.cursor-plugin/plugin.json` fallbacks).
- Installed example `~/.codex/.tmp/marketplaces/context-mode/.codex-plugin/plugin.json` has
  `name`, `version`, `description`, `author`, `homepage`, `repository`, `license`,
  `keywords`, plus:
  - `"skills": "./skills/"`
  - `"hooks": "./.codex-plugin/hooks.json"`
  - `"mcpServers": "./.codex-plugin/mcp.json"`
  - `"interface": { "displayName": ..., "shortDescription": ..., "developerName": ...,
    "category": ... }`
- Marketplace manifest location observed: `.agents/plugins/marketplace.json` with structure:

```json
{
  "name": "context-mode",
  "interface": { "displayName": "context-mode" },
  "plugins": [
    {
      "name": "context-mode",
      "source": { "source": "local", "path": "./plugins/claude-code" },
      "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
      "category": "Productivity"
    }
  ]
}
```

  Binary strings also mention `.agents/plugins/api_marketplace.json`,
  `.claude-plugin/marketplace.json`, and `.cursor-plugin/marketplace.json`; local source
  paths must start with `./` and stay under the marketplace root. Context-mode's installed
  docs note Codex 0.156.1 read a local marketplace folder only when it is a git repo. The
  temp skeleton above was not installed or validated via a Codex command because no native
  validation command exists.

### Hooks default-off

- `codex features list` (exact relevant lines, exit `0`):

```text
hooks                                    stable             true
plugin_discovery_prefetch                removed            false
plugin_hooks                             removed            false
plugin_sharing                           stable             true
plugins                                  stable             true
recommended_plugins                      stable              false
remote_plugin                            stable             true
```

- `codex exec --help` exposes `--dangerously-bypass-hook-trust` ("Run enabled hooks without
  requiring persisted hook trust for this invocation. DANGEROUS. Intended only for automation
  that already vets hook sources"), which confirms persisted hook trust is required by default.
- Installed context-mode/ecc plugin docs (written for Codex 0.156.1/0.166) state plugin hooks
  are listed `untrusted` after `codex plugin add` until approved via `/hooks` or a persisted
  `[hooks.state]` trust table, and that trust is bound to the plugin contents and re-requested
  after plugin updates. For installed 0.179.0, the old `plugin_hooks` feature flag is listed
  as `removed` (so the spec's `[features].plugin_hooks = true` toggle is not a live 0.179.0
  feature list entry); hook trust remains explicit and default-off. Not live-tested here.

### Isolated headless invocation (`codex exec --help`)

Flags visible in `codex exec --help` relevant to isolation/structured output:

- Prompt via stdin: `[PROMPT]` may be `-`; stdin is read as instructions (no shell
  interpolation needed when prompt is fed via stdin/file).
- Session/persistence: `--ephemeral` ("Run without persisting session files to disk").
- Config/rules: `--ignore-user-config` ("Do not load `$CODEX_HOME/config.toml`; auth still
  uses `CODEX_HOME`"), `--ignore-rules` ("Do not load user or project execpolicy `.rules`
  files"), `--strict-config`.
- Subagents/tools: `--no-subagents` ("Disable subagent tools by default for a new local
  thread"); `--sandbox read-only` selects a read-only sandbox policy but does **not** remove
  tools; `--skip-git-repo-check` permits non-repo runs; `--cd <DIR>` sets working root.
- Structured output: `--output-schema <FILE>` (JSON Schema for final response shape),
  `--json` (events to stdout as JSONL), `-o/--output-last-message <FILE>` (last message file).
- No flag visible in `codex exec --help` disables all tools/MCP/skills/hooks (no
  `--no-tools`, `--tools <none>`, `--no-mcp`, etc.), and no cost/usage flag is visible; whether
  `--json` events include usage/cost cannot be verified without a real model call.

**`codex backend safe: no`** — it cannot ship yet as an automatic/unattended generation
backend: the installed CLI has no visible flag guaranteeing zero tools/MCP/skills/hooks, and
no visible cost/usage flag. The closest candidate argv using only visible flags is:

```sh
codex exec --ephemeral --ignore-user-config --ignore-rules --no-subagents \
  --sandbox read-only --skip-git-repo-check \
  --output-schema <schema.json> --json -o <last.txt> -
```

This still permits read-only model tools (sandbox policy only restricts writes) and does not
guarantee disabled MCP/skills/hooks, so it is not safe isolation for the automatic backend.
The Codex plugin itself can still ship via skill + bundled CLI + loopback viewer; hooks remain
optional/trust-gated.

---

## Step 4: `hooks/turn.sh` environment assumptions

Exact inspection commands:

- `sh -n mods/walkthrough/hooks/turn.sh` — exit `0` (valid POSIX shell syntax).
- `git log -1 --format='%H %s' -- mods/walkthrough/hooks/turn.sh`:

```text
df2fdc046c1d4711401ccc3da37003438189b933 Start no turn for a background task's notification
```

- `grep` for bash-only constructs (`^function `, `^local `, `[[ `, `<<<`, `pipefail`,
  `set -o`) returned no matches.
- Shebang is `#!/bin/sh` (line 1). External commands observed by inspection:
  `sh`, `git`, and standard POSIX userland utilities `sed`, `head`, `cp`, `xargs`, `find`,
  `grep`, `ls`, `sort`, `cut`, `date`, `mkdir`, `cat`, `mv`, `rm`, `tail` (plus `printf`
  builtin). No Node, bash-specific syntax, or non-POSIX tools are used. Note: the header
  comment says "Needs only sh and git" (line 26), but implementation details rely on the
  standard POSIX utility set above as well as `git`; this matches a POSIX `sh` hook
  environment.

### Exact `WALKTHROUGH_HOME` replacement points (no code change in this task)

- **Base path, line 31** — currently hardcoded to the legacy Herdr path:

```sh
base="${HOME}/.herdr/walkthrough/turns"
```

  Must resolve `WALKTHROUGH_HOME` when set, else canonical `~/.walkthrough`, and append
  `/turns` (legacy `~/.herdr/walkthrough` is copied/migrated, never moved or deleted).

- **Cleanup path, line 141** — hardcoded legacy cleanup that would stop matching once the base
  above changes:

```sh
rm -f "${HOME}/.herdr/walkthrough/turns/input.$$" 2>/dev/null
```

  Must use the same resolved new base (e.g. `"$base/input.$$"`) so the temp input path is
  cleaned in the new data directory.

- Comment line 8 (`# ~/.herdr/walkthrough/turns/<repo key>/<seconds>-<pid>/`) also documents
  the old path and should be updated when the path changes (documentation only).

---

## Unverified items / follow-ups for later plans

- Live Claude terminal CLI pane rendering and `claude -p` render-hook behavior were not run
  (no real model/network). Missing commands are listed in Step 2.
- Claude directory-profile `--profile directory` would fail the skeleton on
  `README_MISSING`; default validate passes. Real client plugin must include README/icon
  metadata as required.
- Codex plugin install/marketplace-add/hook-trust and live `codex exec` isolated invocation
  were not run against a real provider. No Codex plugin validator exists in 0.179.0; layout
  findings come from local examples/docs and help output. `codex backend safe: no` until
  isolation and cost parsing are verified with a safe harness or CLI support.
- `turn.sh` behavior after changing the data base (including legacy compatibility) was not
  executed here; only static shell inspection and `sh -n` were performed.
