<p align="center">
  <img src="assets/banner.png" alt="pi-persona — supervised multi-agent orchestration for Pi">
</p>

# pi-persona

**Run a team of coding agents from one Pi terminal.** Split a review across models, watch the
tool calls live, and redirect a worker with **F9**. When a fix comes back, see exactly which
patch the tests ran against.

[![CI](https://github.com/AeonDave/pi-persona/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AeonDave/pi-persona/actions/workflows/test.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/AeonDave/pi-persona/badge)](https://scorecard.dev/viewer/?uri=github.com/AeonDave/pi-persona)
[![npm version](https://img.shields.io/npm/v/@aeondave/pi-persona?logo=npm)](https://www.npmjs.com/package/@aeondave/pi-persona)

[Quick start](#quick-start) · [Features](#features) · [Benchmarks](#quality-and-benchmarks) · [Demos](#see-it-work) · [Docs](#documentation)

## Quick start

Use **Pi 1.10.0**, **Node.js ≥ 22.19** and a model provider configured in Pi.

```sh
pi install npm:@aeondave/pi-persona
```

Start Pi in your project. Install the bundled personas and workers, then select Dev:

```text
/persona seed
/persona dev
```

Try this on a branch with uncommitted changes:

> Give one worker the diff and another the tests. Which regressions could ship unnoticed?
> Cite files and lines. Don’t edit anything.

Press **F9** to read either conversation. The batch reports back once, with both results.
Next time, start with `pi --persona dev` or [set a project default](docs/REFERENCE.md#initial-persona).

<details>
<summary>Using codemode with native search or PowerShell</summary>

With Pi’s default settings, pi-persona enables `grep`, `find` and `ls`, plus `powershell` on
Windows. If you set `defaultTools` yourself, even to `["+codemode"]`, add the tools you want
to that list in `~/.pi/agent/settings.json`. This Windows example also keeps codemode enabled.

```json
{
  "defaultTools": ["+codemode", "+grep", "+find", "+ls", "+powershell"]
}
```

On macOS or Linux, omit `+powershell`. Keep your other settings when editing the file, then
start a new Pi session. If an additions-only list leaves eligible native tools inactive,
the TUI names them once at startup. [Native tools and permissions](docs/REFERENCE.md#native-ossearch-tools)

</details>

<details>
<summary>Project-only install, version pins and updates</summary>

| Option | Command |
|---|---|
| Install for this project | `pi install -l npm:@aeondave/pi-persona` |
| Pin an npm release | `pi install npm:@aeondave/pi-persona@2.0.0` |
| Pin the Git tag | `pi install git:github.com/AeonDave/pi-persona@v2.0.0` |
| Update an unpinned npm install | `pi update npm:@aeondave/pi-persona` |

Restart Pi after updating. Run `/persona seed` to add new personas and workers while keeping
your edits. Change pins explicitly. When moving from Git to npm, remove the exact
Git source first, for example `pi remove git:github.com/AeonDave/pi-persona` for an unpinned install.

</details>

## Features

| When you need to… | What Persona does |
|---|---|
| **Split a job** | Give each [worker](docs/REFERENCE.md#multi-agent-quick-start) its own model, tools and skills. Steer or stop it live. |
| **Verify a fix** | Run tests in a [Git worktree](docs/REFERENCE.md#verifying-isolated-changes). If the check changes the patch, the report flags it for a recheck, even on exit 0. |
| **Challenge a draft** | Run a [critic loop](docs/STRATEGIES.md) that tracks open and reopened defects, or compare independent answers in a blind review. |
| **Pick up tomorrow** | [Resume a saved worker](docs/REFERENCE.md#continuing-a-worker-conversation) or [compare an archived export](docs/REFERENCE.md#check-a-historical-export) with today's checkout. |
| **Coordinate work** | Chain dependent steps in a [flow](docs/REFERENCE.md#flows), watch [background jobs](docs/MONITORS.md), or share tasks across sessions with [Exocom](docs/COLLABORATION.md). |

## Quality and benchmarks

**What does a passing test prove?** A worker can report success, but a text-only diff cannot
pass worktree verification. Persona records the Git base and hashes the patch before and after the check.

| Development benchmark | Result |
|---|---|
| Engineering pilot · Sonnet 5.5 | **12/12 accepted** across a bug fix, a refactor and a review in four configurations. Plain Pi cost least on all three small tasks. |
| Dev prompt + tool definitions · Pi 1.10.0 | **8.5% smaller** across two revisions (46,329 → 42,409 UTF-16 units), with the same 19 tools. |

These are separate development snapshots, not a speedup claim. [Cases and costs](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#engineering-comparison-direct-work-or-a-separate-reader) · [Prompt measurements](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#development-recheck--2026-12-16) · [Windows and Linux CI](https://github.com/AeonDave/pi-persona/actions/workflows/test.yml)

## See it work

<details>
<summary>Delegate a fix, steer workers, run a MAGI vote, collaborate across sessions and watch background jobs</summary>

| Workflow | Recording |
|---|---|
| Delegate and verify a fix | ![Three workers investigate in parallel before the supervisor fixes the bug and runs the tests.](assets/demo-team.gif) |
| Inspect, steer and stop | ![The operator opens F9, redirects one worker and stops another.](assets/demo-steer.gif) |
| Decide with a council | ![MAGI collects three votes and reports the ruling with dissent.](assets/demo-council.gif) |
| Collaborate with Exocom | ![Two Pi sessions discover each other and exchange a review request and answer.](assets/demo-exocom.gif) |
| Monitor jobs in F9 | ![A background build, a deploy monitor and a timer report back as events arrive.](assets/demo-jobs.gif) |

The recordings use the real Pi interface and scripted model replies.
[Recording script](https://github.com/AeonDave/pi-persona/blob/main/scripts/demo/record.mjs)

</details>

### Controls

| Control | Action |
|---|---|
| **F8** or `/persona <name>` | Switch persona. Use `/persona off` to turn it off. |
| **F9** or `/agents` | Open the live view. Select a worker and press **Enter** to read its chat, then `/` to search. In the live list, press `s` to steer or `x` to stop the selected worker. |
| Click a card or **Ctrl+O** | Expand prompts, results and diagnostics. Ctrl+O is Pi’s default expand binding. |
| `/peek` | Show a compact progress summary. |
| `/persona-settings` or `/doctor` | Change preferences and model assignments, or diagnose configuration. |

Steering reaches in-process workers during a run. Child-process workers receive it as a queued
follow-up. [Worker controls](docs/REFERENCE.md#reading-and-messaging-workers)

## Personas

Switch with **F8**. A persona guides the supervisor; workers handle individual assignments.

| Start with | For |
|---|---|
| `dev` | Choose an approach, challenge assumptions and verify the change. |
| `audit` · `planner` · `researcher` | Review a diff, plan a migration or check sources. |
| `multiagent` · `swarm` | Coordinate specialists or repeat a task across independent items. |
| `magi` · `judge` | See the dissent behind a vote or compare proposals anonymously. |

[All 12 personas](docs/EXPERIENCE.md#choose-a-starting-persona) · [Tool preferences](docs/REFERENCE.md#persona-tool-preferences) · [Context cost](docs/REFERENCE.md#fixed-context-cost)

<details>
<summary>Customize the team and explore more workflows</summary>

Edit `~/.pi/agent/persona/agents/` or a trusted project's `.pi/agents/`, then run
`/persona reload`. Seeding keeps customizations. **`/persona restore` overwrites bundled defaults, including your edits.**

### Collaborate with another Pi

Run `pi --exocom --persona dev` in two terminals in the same workspace. Ask one session to
send the other a review request. [Cross-workspace setup](docs/COLLABORATION.md)

### Explore source code

Find a declaration with `code_outline`, then read just its lines in one [codemode call](docs/REFERENCE.md#native-codemode).
[Languages](docs/REFERENCE.md#multilanguage-code-outline) · [Nested AGENTS.md](docs/REFERENCE.md#nested-project-instructions) · [Structured findings](docs/REFERENCE.md#structured-results)

### Display an image

Use `show_image` for display or `read` for model analysis. In Herdr, Persona draws previews
with terminal cells, including a strip of up to six images from a `codemode` result.
[Image modes and native graphics](docs/REFERENCE.md#terminal-image-preview)

</details>

## Optional memory companion

Persona works without Mind. [pi-persona-mind](https://github.com/AeonDave/pi-persona-mind#readme)
requires a compatible Persona loaded in the same Pi instance. For project and persona memory,
session notes and the F10 inspector, run `pi install npm:@aeondave/pi-persona-mind`, then restart
Pi or use `/reload`.

## Documentation

[Everyday use](docs/EXPERIENCE.md) · [Tool inventory](docs/REFERENCE.md#tool-inventory) · [Reference](docs/REFERENCE.md) · [Architecture](docs/ARCHITECTURE.md) ·
[Documentation index](docs/README.md) · [Changelog](CHANGELOG.md)

## Develop

From a checkout: `npm ci`, `npm run typecheck`, `npm test` (requires `rg` and `fd`).
`npm run evals` runs offline; `--model <provider/id>` spends tokens.
[Release checks and live wake smoke](AGENTS.md#commands) · [Security](SECURITY.md) · [MIT license](LICENSE)
