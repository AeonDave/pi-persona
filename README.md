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

On macOS or Linux, omit `+powershell`. Keep your other settings when editing the file, then
start a new Pi session. If an additions-only list leaves eligible native tools inactive,
the TUI names them once at startup. [Native tools and permissions](docs/REFERENCE.md#native-ossearch-tools)

</details>

<details>
<summary>Project-only install, version pins and updates</summary>

| Option | Command |
|---|---|
| Install for this project | `pi install -l npm:@aeondave/pi-persona` |
| Pin an npm release | `pi install npm:@aeondave/pi-persona@3.1.1` |
| Pin the Git tag | `pi install git:github.com/AeonDave/pi-persona@v3.1.1` |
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

A persona changes the method and can apply explicit policies. It does not guarantee
a better answer. In [matched checks](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#supervisor-outcome-review--2026-12-28),
both plain Pi and the plugin made arithmetic errors on one model. Ask for a
reproducible calculation before relying on consequential numbers. When no worker
can run, Persona omits the worker-launch declarations; otherwise it keeps authorized
tools discoverable rather than guessing which ones a short request needs.

In a [17-tool OpenAI comparison](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#tool-declarations-and-log-previews),
shorter declarations freed 739 input tokens. Tool selection held steady (not a test of
permission or successful execution), but the older
declarations had more cache hits and cost less in those runs. On 12 deliberately noisy
log previews, Terra found the requested diagnostic in 5 → 12 cases and Luna in 4 → 11.
A [second comparison](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#merge-checks-diagnostics-and-reassessment)
tests competing errors in one log. Use [full retained logs](docs/MONITORS.md#session-owned-logs-and-results)
when a preview isn't enough.

In a [follow-up with repeated prompts](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#follow-up-cache-and-tool-recovery),
the compact catalog cost less on repeated requests, but not consistently across the whole run.
Intercom now explains how to recover from a misplaced worker task or a wrong paging field
without starting work or marking a report as read.

When a native codemode script finishes but an `edit` or `write` fails, the model now sees
which mutation to check without receiving discarded file contents. Repeated delegation
checkpoints keep the trigger and next action without reprinting unchanged rosters and models.

In [four paired file repairs per model](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#tool-feedback-recovering-a-partial-edit),
both versions finished every repair. On OpenAI Terra, reads fell from 16 to 8 and model
requests from 24 to 16. Luna made one fewer read and cost 1.6% more at catalog prices.
These are synthetic partial edits, not a general speed or cost forecast.

**Start with the simplest approach that passes the checks.** On four small project tasks with
two variants each, a snapshot taken before 3.0.0 passed two more cases than 2.0.0.
The table charges failed attempts to the results that passed.

| Matched project tasks · Terra low | Accepted | Seconds / accepted | Catalog USD / accepted |
|---|---:|---:|---:|
| Plain Pi | 7/8 | 12.02 | $0.002717 |
| Persona 2.0.0 | 6/8 | 13.12 | $0.003159 |
| Snapshot before 3.0.0 | 8/8 | 10.77 | $0.002393 |

Compared with 2.0.0, that is **17.9% less time and 24.2% lower cost per accepted result**.
Total time and estimated spend actually rose (78.72 → 86.14 s; $0.01896 → $0.01915).
All misses came from one fee calculation. In a separate test of reopened sessions, all three
methods passed 3/3 and plain Pi was fastest and cheapest on average.

These are small, synthetic live-model studies, not a forecast or a bill. [Methods, evidence and limits](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#post-release-comparisons) · [When a worker cost more](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#engineering-comparison-direct-work-or-a-separate-reader)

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
| `/persona-settings` or `/doctor` | Change preferences and model assignments, or diagnose configuration. |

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
quality. [Tool feedback benchmarks](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#tool-feedback-recovering-a-partial-edit)
include a local aggregate census, `--feedback` for receipts and `--feedback-recovery` for
native edits. Adding `--model <provider/id>` makes billable requests.

[Evaluation method](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#outcome-evaluation-protocol) · [Release checks](AGENTS.md#commands) · [Security](SECURITY.md) · [MIT license](LICENSE)
