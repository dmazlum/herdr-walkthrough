# ◆ Walkthrough

[![CI](https://github.com/dmazlum/herdr-walkthrough/actions/workflows/ci.yml/badge.svg)](https://github.com/dmazlum/herdr-walkthrough/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Read a change one idea at a time.**

A new shipping option touches the price calculator, checkout, the order summary and a test.
**Walkthrough** is a [Herdr](https://herdr.dev) mod that groups related edits into steps.
Follow the new pricing rule from the function that defines it to the checkout that calls it,
with the actual diff below each explanation.

[Quick start](#quick-start) · [Models](#models) · [Last turn](#last-turn) · [Shortcuts](#keyboard-shortcuts) · [Releases](https://github.com/dmazlum/herdr-walkthrough/releases)

![Walkthrough for Herdr with an example pricing diff and the seven supported diff sources](preview.png)

<details>
<summary>See the full step in Herdr</summary>

![Codex explaining express delivery pricing across shipping.js, checkout.js and their tests in the Walkthrough dialog](assets/walkthrough.png)

</details>

## Features

- **Recap** shows what changed and why. Select a component in the architecture diagram to inspect its connections and jump to the relevant code.
- **Task** links each request to the steps that address it. See what the diff shows, partially shows or leaves out. You can supply your own task or turn matching off.
- The **Contracts** page compares database, Protobuf and public API changes side by side, with links to the supporting diff.
- **Reading progress** follows the code across staging and regeneration. Walkthrough flags [outdated steps](#when-the-code-changes) and lists unexplained edits under **Not covered**.
- **Line comments** let you select a line and send feedback with the surrounding code to an agent in the same space.
- **Sharing** lets you copy a report as Markdown or post it as a GitHub pull request comment after confirmation. The posted report only includes the Task section when it comes from that PR’s description.

## Quick start

You'll need **Herdr desktop 0.1.9+**, **Git** and one configured [model CLI](#models).
Use a local Herdr space. For pull requests, sign in to the [GitHub CLI](https://cli.github.com/) with `gh auth login`.

**1. Ask your agent in Herdr to install Walkthrough.**

```text
Install the Walkthrough mod from github.com/dmazlum/herdr-walkthrough following RECIPE.md.
```

<details>
<summary>Install manually</summary>

```sh
git clone https://github.com/dmazlum/herdr-walkthrough.git
mkdir -p ~/.config/herdr-app/mods
cp -R herdr-walkthrough/mods/walkthrough ~/.config/herdr-app/mods/
herdr-app check ~/.config/herdr-app/mods/walkthrough
```

Merge the binding in [keys.json](keys.json) into `~/.config/herdr-app/keys.json`.
Keep your existing bindings. The [Claude Code hooks](#last-turn) are optional.

</details>

**2. Focus a terminal in a Git repository** and press `Cmd+Shift+K` on macOS.
On Herdr 0.1.18+, you can also choose **Open Walkthrough** or **Open Walkthrough in a tab** from the command palette.

**3. Pick a source, model and language**, then press **Generate**. Start with **Uncommitted**
to see your staged, unstaged and new files. Use `→` to move from Recap to the next page.

## Models

Choose the CLI that writes the report independently of the agent that edited the code.
For example, Codex can explain a change made by Claude Code. Reports are available in 14 languages.

| Backend | Model choices | Automatic Last turn reports |
| --- | --- | --- |
| Claude Code (default) | Haiku, Sonnet, Opus | Haiku |
| Codex | GPT-6 Luna, GPT-6.2 Sol, GPT-6.3 Astra, Codex default | GPT-6 Luna |
| pi | pi default, DeepSeek Flash, DeepSeek V4 Pro, DeepSeek Chat | pi default |

For Codex, run `codex login` and choose **Codex** in the toolbar. Start with **Luna**
for a low-cost summary, **Sol** for everyday changes or **Astra** for complex changes.
**Codex default** lets the CLI choose. Walkthrough runs `codex exec` in an ephemeral,
read-only session that skips user configuration, including model overrides.

If a backend is missing, check that `claude --version`, `codex --version` or `pi --version`
works on Herdr's PATH. Only the selected CLI is required.

## What to read

| Source | Changes included | Where the task comes from |
| --- | --- | --- |
| Uncommitted | Staged, unstaged and untracked files | Prompts since the last commit |
| Staged | Changes in the Git index | Prompts since the last commit |
| Unstaged | Working tree edits and untracked files | Prompts since the last commit |
| Branch | Changes since the common ancestor with the base branch, including local edits | Prompts since the branch diverged |
| Commit | A commit compared with its first parent | Commit message |
| Pull request | The diff GitHub returns for an open PR | PR description |
| Last turn | Changes between two recorded snapshots | The agent's prompt |

### When the code changes

Walkthrough marks a step **Outdated** when the code it explains changes or disappears.
In the example below, the shipping fee changed after the report was written. The step
still shows the checkout and test code. The new pricing edit appears under **Not covered**.
Choose **Regenerate** to update the explanation.

<details>
<summary>See the same step after the shipping fee changed</summary>

![Walkthrough flags one outdated step and shows that one of three code changes no longer matches the report](assets/changed-step.png)

</details>

## Last turn

Pick one of the last 20 recorded turns in the repository. Recording captures changes
between snapshots, so edits made by other people or tools during that interval can appear too.

- **Codex, pi and OpenCode** — In **Last turn**, turn on **Record** and leave Walkthrough open.
  It checks local sessions every three seconds. A turn can miss edits made before the first
  snapshot and ends after a minute of inactivity in both the session and the working tree.
- **Claude Code** — Use **Copy settings** in the empty **Last turn** tab and merge the
  [two hooks](RECIPE.md#hooks-for-last-turn) into `~/.claude/settings.json`. Keep existing hooks.
  The hooks take snapshots when you send a prompt and when Claude stops, even with Walkthrough closed.

**Auto** is on by default. While Walkthrough is open, it can generate a report for an eligible
completed turn of up to 300 hunks using the automatic model above. Turn **Auto** off to require
**Generate**. Recording and automatic generation are separate settings.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Cmd+Shift+K` | Open Walkthrough for the focused terminal |
| `→` / `J` / `N` | Next page |
| `←` / `K` / `P` | Previous page |
| `X` | Mark the current step read or unread |
| `U` | Toggle unread steps only |
| `T` / `R` | Go to Task when available, or Recap |
| `Esc` | Dismiss the current menu, editor or dialog |

To read alongside your agent, open a pane on the right with **Branch** selected.

```sh
herdr-app do pane.split --direction right --mod walkthrough --props '{"scope":"branch"}'
```

## Privacy and cost

Generating a report sends the selected diff, task and preferences to the configured model
through its CLI. **Auto** can do this without a click. Usage counts toward your plan or
API bill. The report shows cost when available. Codex reports omit the dollar amount.

- **Task matching** can read local Claude Code, Codex, pi and OpenCode prompts for this repository across sessions. Review the task or choose **Off** before generating.
- **Large changes** have limits. Walkthrough skips generated file contents, reads up to 300 untracked files of at most 1 MiB each, and refuses prompts over 640,000 characters.
- **Local storage** under `~/.herdr/walkthrough/` includes recent reports, tasks, turn snapshots and job files. Add tone or language preferences to `preferences.md` in that folder. Matching reports reopen from cache. Switching models gives each model its own report.
- **Update checks** run when you open Walkthrough. Successful checks are cached for a day. Choose **Stop checking** to disable the check.

## Updates and development

To update an installed copy, ask your agent in Herdr to run the [update procedure](RECIPE.md#updating-it-for-the-agent-doing-it).

```text
Update the Walkthrough mod from github.com/dmazlum/herdr-walkthrough to its latest release.
```

From a checkout, run the tests and validate the mod before copying changes into Herdr.

```sh
npm test
herdr-app check mods/walkthrough
```

[Mod reference](RECIPE.md) · [Report a bug](https://github.com/dmazlum/herdr-walkthrough/issues/new) · [MIT license](LICENSE)
