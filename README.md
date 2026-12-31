<p align="center">
  <img src="assets/banner.png" alt="pi-persona — supervised multi-agent orchestration for Pi">
</p>

# pi-persona

**Work directly in Pi or bring in a second pair of eyes.** Give a worker a bounded task,
watch its tool calls and steer it with **F9**. When a fix comes back, check which patch the
tests actually covered. Persona works without a memory service or a separate dashboard.

[![CI](https://github.com/AeonDave/pi-persona/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AeonDave/pi-persona/actions/workflows/test.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/AeonDave/pi-persona/badge)](https://scorecard.dev/viewer/?uri=github.com/AeonDave/pi-persona)
[![npm version](https://img.shields.io/npm/v/@aeondave/pi-persona?logo=npm)](https://www.npmjs.com/package/@aeondave/pi-persona)

[Quick start](#quick-start) · [Features](#features) · [Target mode](#target-mode) · [Handoff](#handoff) · [Memory](#optional-memory-companion) · [Benchmarks](#quality-and-benchmarks) · [Demos](#see-it-work) · [Docs](#documentation)

## Quick start

Use **Pi 1.12.0** and **Node.js ≥ 26** with a configured model provider.

```sh
pi install npm:@aeondave/pi-persona
```

Start Pi in your project. With no persona selected, the model chooses its own approach.
In 3.2, standalone naming is optional. When upgrading, keep your installed persona
files: the former Minimal template is no longer bundled, but your copy is not deleted.
For a coding supervisor and a ready-made team, install the bundled definitions and select Dev:

```text
/persona seed
/persona dev
```

Ask for the result, not a workflow. For example:

> Check the uncommitted changes against the tests. Which regressions could ship unnoticed?
> Cite files and lines. Don’t edit anything.

Dev can inspect the change directly or involve specialists. Press **F9** to supervise their
work. **F8** switches persona; `/persona off` removes the persona, not the plugin or workers.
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

On macOS or Linux, omit `+powershell`. **Run `/doctor` first** to see what is active,
what your persona recommends and a JSON fragment when a safe edit is available.
In the TUI, `/doctor fix` previews additions to your Pi **user** settings for all projects
using this profile. Choose Apply to save, then `/reload` or restart when ready.
No model call, project edit or automatic reload. [Tool setup and limits](docs/REFERENCE.md#native-ossearch-tools)

</details>

<details>
<summary>Project-only install, version pins and updates</summary>

| Option | Command |
|---|---|
| Install for this project | `pi install -l npm:@aeondave/pi-persona` |
| Pin an npm release | `pi install npm:@aeondave/pi-persona@3.2.1` |
| Pin the Git tag | `pi install git:github.com/AeonDave/pi-persona@v3.2.1` |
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
| **Pick up tomorrow** | [Resume a saved worker](docs/REFERENCE.md#continuing-a-worker-conversation) or [compare a recent export](docs/REFERENCE.md#check-a-historical-export) with today's checkout. [Report retention](docs/REFERENCE.md#data-retention-and-cleanup). |
| **Coordinate work** | Chain dependent steps in a [flow](docs/REFERENCE.md#flows), watch [background jobs](docs/MONITORS.md), or share tasks across sessions with [Exocom](docs/COLLABORATION.md). |

## Target mode

Give the supervisor an explicit objective in the current session (experimental, TUI or RPC):

```text
/target --check "npm test" Fix the failing CSV parser without changing the public API.
```

Persona records the exit of the exact command if the supervisor runs it. It won't execute
the command or retry a failure on its own. By default the supervisor can request **one extra
reassessment** after new evidence. Use `--extra 0` for observation only. This limit counts
extra decisions, not tool calls or worker reports.

Use `/target status` to see the objective, configured check and extra rounds used. `/target pause`
stops further reassessments, not a running command or worker. Switching persona or model pauses
the target too. Restore the original pair before `/target resume`, which starts a fresh
allowance. `/reload` discards the target. [Limits and controls](docs/REFERENCE.md#target-mode)

## Handoff

Use `/compact` to stay on the same task, `/new` to start empty, or
`/handoff` to carry decisions, evidence and open questions across a long session into a fresh
one. Give it a goal to narrow the context:

```text
/handoff Recheck the failed export on r18. Keep the public API unchanged.
```

Confirm one model request, then edit the draft. **Ctrl+X** copies the entire edited text
without closing the review. The local handoff keeps the selected persona,
model and effort when available. It **does not send** the draft. Return to the source with `/resume`.

To keep the source open, describe a [separate window](docs/REFERENCE.md#independent-pi-windows):

```text
/handoff Open a separate Pi with Dev and openai/gpt-6-luna high. Focus on the export tests.
```

Ask to join your active Exocom group if needed. Starting work immediately requires an explicit
choice. [What gets transferred](docs/REFERENCE.md#handoff-to-a-fresh-session)

## Quality and benchmarks

[Current benchmarks](docs/BENCHMARK.md) · [Quality roadmap](https://github.com/AeonDave/pi-persona/blob/main/ROADMAP.md)

The 3.2 development build matched 3.1.1 on six Italian chat requests (four
accepted each) with half the model calls. On Terra, all five tested configurations
passed four new Dev tasks. The candidate missed a minimum transfer time on an
everyday task that the other four got right.

These are restricted trials, not a general quality win. Check the final files
and the actual verification result separately: a valid change can survive a
refused check. The report includes interruptions and the evaluator correction.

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
| [`/target`](#target-mode) | Start a bounded objective or inspect, pause, resume or clear it. |
| [`/handoff [goal]`](#handoff) | Review a focused brief for a fresh session here or in a separate window. |
| `/persona-settings` or `/doctor` | Change Persona preferences and model assignments, or diagnose configuration. `/doctor fix` previews Pi tool defaults. |

Steering reaches in-process workers during a run. Child-process workers receive it as a queued
follow-up. [Worker controls](docs/REFERENCE.md#reading-and-messaging-workers)

**After a restore**, check the notice before restarting a job. A lost worker, script or monitor
won't report back, but a command it started may still be running. This can happen even after
an ordinary close with Git Bash on Windows. Check the process and any [retained logs](docs/MONITORS.md#session-owned-logs-and-results)
before repeating a command that changes files or deploys code.

## Personas

Switch with **F8**. A persona guides the supervisor; workers handle individual assignments.

| Start with | For |
|---|---|
| `dev` | Choose an approach, challenge assumptions and verify the change. |
| `audit` · `planner` · `researcher` | Review a diff, plan a migration or check sources. |
| `multiagent` · `swarm` | Coordinate specialists or repeat a task across independent items. |
| `magi` · `judge` | See the dissent behind a vote or compare proposals anonymously. |

Want your own supervisor? Try “Create a persona that reconciles bakery orders against
oven capacity, flags shortfalls and never promises a delivery date.” The
[authoring guide](docs/EXPERIENCE.md#create-a-persona-from-a-request) loads on demand.

[Bundled personas](docs/EXPERIENCE.md#choose-a-starting-persona) · [Tool preferences](docs/REFERENCE.md#persona-tool-preferences) · [Context cost](docs/REFERENCE.md#fixed-context-cost)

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

### See data, not just text

Ask for a chart, a function plot, a distribution or a step of an algorithm. The model writes a
few lines and Persona draws them in the conversation:

````markdown
```viz
line Damped oscillation
signal = exp(-x/5) * sin(3x)
envelope = exp(-x/5)
x = 0..12
```
````

Lines are real graphics in Kitty, Ghostty, WezTerm and iTerm2, and characters elsewhere.
[Kinds, examples and limits](docs/REFERENCE.md#charts-and-data-structures)

### Display an image

Use `show_image` for display or `read` for model analysis. Cell terminals show
a strip of up to six `codemode` images, including Herdr in automatic mode.
[Image modes and native graphics](docs/REFERENCE.md#terminal-image-preview)

</details>

## Optional memory companion

Persona works without [pi-persona-mind](https://github.com/AeonDave/pi-persona-mind#readme).
To keep project decisions, branch notes and preferences, run `pi install npm:@aeondave/pi-persona-mind`
and restart Pi or use `/reload`. Press **F10** to inspect saved facts and **Tab** to see the last
reference Mind prepared for the supervisor.

- **Switching profiles:** `/persona off` keeps Mind active. Its neutral profile has its own
  preferences. Save a rule for the project if it should follow every persona in that repository.
- **Working toward a target:** Mind can supply a saved rule, but only Persona controls whether
  the target continues. Include project rules in worker assignments: workers receive persona
  and shared memory, not project facts or branch notes. [Try the CSV example](https://github.com/AeonDave/pi-persona-mind#try-a-target-with-a-project-rule).
- **Controlling memory:** denying the `memory` and `backlog` tools does not disable automatic
  notes or remove saved facts from context. To stop automatic notes, set **Memory capture mode**
  to `off` in `/persona-settings` and reload. Disable Mind to work without its reference.

## Documentation

[Everyday use](docs/EXPERIENCE.md) · [Tool inventory](docs/REFERENCE.md#tool-inventory) · [Reference](docs/REFERENCE.md) · [Architecture](docs/ARCHITECTURE.md) ·
[Documentation index](docs/README.md) · [Changelog](CHANGELOG.md)

## Develop

Use Node 26 (`.node-version`) and put `rg` and `fd` on your PATH. From the checkout:

```sh
npm ci
npm run typecheck
npm test
```

To try this checkout instead of npm, use `pi install /absolute/path/to/pi-persona` with a
profile that doesn't already load Persona. After editing the extension, use `/reload`.

Run `npm run evals -- --workflows` for project pairs or `npm run evals -- --challenges`
for linked changes and conflicting evidence. Scripted replies test the harness, not model
quality. [Earlier tool feedback studies](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#tool-feedback-recovering-a-partial-edit)
include a local aggregate census, `--feedback` for receipts and `--feedback-recovery` for
native edits. Adding `--model <provider/id>` makes billable requests.

[Evaluation method](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#outcome-evaluation-protocol) · [Release checks](AGENTS.md#commands) · [Security](SECURITY.md) · [MIT license](LICENSE)
