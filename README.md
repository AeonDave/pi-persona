<p align="center">
  <img src="assets/banner.png" alt="pi-persona — supervised multi-agent orchestration for Pi">
</p>

# pi-persona

Give the Pi coding agent a team of workers. Delegate independent tasks in parallel, watch their
tool calls and conversations live, and steer or stop work from the terminal. The supervisor
collects the reports and integrates the results.

[![CI](https://github.com/AeonDave/pi-persona/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AeonDave/pi-persona/actions/workflows/test.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/AeonDave/pi-persona/badge)](https://scorecard.dev/viewer/?uri=github.com/AeonDave/pi-persona)
[![npm version](https://img.shields.io/npm/v/@aeondave/pi-persona?logo=npm)](https://www.npmjs.com/package/@aeondave/pi-persona)

[Quick start](#quick-start) · [Features](#features) · [Demos](#see-it-work) · [Personas](#personas) · [Documentation](#documentation)

## Quick start

Use **Node.js ≥ 22.19** and configure a model provider in Pi. This checkout targets **Pi 1.10.0**.
For earlier versions, check the README at the [corresponding Git tag](https://github.com/AeonDave/pi-persona/tags).

```sh
pi install npm:@aeondave/pi-persona
```

Start Pi in your project. Run these commands to install the bundled personas and workers, then select `dev` as your supervisor.

```text
/persona seed
/persona dev
```

Try a read-only review in a repository with uncommitted changes.

> Have one worker review the diff for regressions and another check the test coverage. Summarize their findings with file and line references. Leave the files unchanged.

Press **F9** to follow the work. Start later sessions with `pi --persona dev`, or add
`"piPersona": { "defaultPersona": "dev" }` to the project's `.pi/settings.json`. Pi applies the
project setting when it trusts the workspace. Seeding preserves customized files.
[Initial persona settings](docs/REFERENCE.md#initial-persona)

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
| Pin an npm release | `pi install npm:@aeondave/pi-persona@1.21.2` |
| Pin the Git tag | `pi install git:github.com/AeonDave/pi-persona@v1.21.2` |
| Update an unpinned npm install | `pi update npm:@aeondave/pi-persona` |

Restart Pi after updating. Run `/persona seed` to add new personas and workers while keeping
your edits. Change pins explicitly. When moving from Git to npm, remove the exact
Git source first, for example `pi remove git:github.com/AeonDave/pi-persona` for an unpinned install.

</details>

## Features

| Feature | What you can do |
|---|---|
| Parallel workers | Assign each worker a role, tools, skills, model and reasoning effort. In the TUI, a parallel batch reports once when all workers finish and Pi is idle. Headless `pi -p` returns the reports inline. [Delegation](docs/REFERENCE.md#multi-agent-quick-start) |
| Worker chat and controls | Press **F9** to inspect tool calls, search a conversation, steer a live worker or stop it. After a reload, open **recent workers** to read an eligible saved conversation. [Worker controls](docs/REFERENCE.md#reading-and-messaging-workers) |
| Personas and councils | Switch personas, gather independent reviews, run a MAGI vote or put a draft through rounds of critic review. F9 lists the recent verdicts. [Strategies](docs/STRATEGIES.md) |
| Flows | For work whose steps depend on each other, the model writes a short script: find problems in parallel, verify each one, fix what survives. It runs in the background and reports once. [Flows](docs/REFERENCE.md#flows) |
| Reviewable edits | Isolate changes in a Git worktree and run a verification command there. Only the worker's real edits count: a diff in its reply cannot pass, and the report records the Git base and patch hashes. A nonzero exit fails the run and preserves the worktree for inspection. [Verification and recovery](docs/REFERENCE.md#verifying-isolated-changes) |
| Directory-specific instructions | In a trusted workspace with project guidance loaded, Pi requires the model to read applicable nested `AGENTS.md` files before native edits or writes. The same check applies to supervised workers and codemode. [Scope and setup](docs/REFERENCE.md#nested-project-instructions) |
| Reports and follow-ups | Retrieve a retained report after reload or continue a saved worker’s conversation. After compaction the supervisor gets worker status and pending question IDs. [Report retention](docs/REFERENCE.md#data-retention-and-cleanup) · [Worker continuation](docs/REFERENCE.md#continuing-a-worker-conversation) |
| Session collaboration | Exchange questions, tasks and evidence between independent Pi sessions and coordinate who edits which files. [Exocom guide](docs/COLLABORATION.md) |
| Background jobs | Run scripts, watch for events and set timers. Track them alongside workers in F9. [Jobs and timers](docs/MONITORS.md) |
| Structured findings | Collect findings with file, line, severity and evidence, or validate results against your own format. [Result contracts](docs/REFERENCE.md#structured-results) |
| Source navigation | Find functions, types and line ranges with `code_outline`. The extension enables Pi’s native `grep`, `find` and `ls` for implicit default toolsets, plus `powershell` on Windows. [Code outline](#explore-source-code) · [Native tools](docs/REFERENCE.md#native-ossearch-tools) |
| Terminal images | See the screenshot Pi is analyzing directly in its `read` row, or display a local image with `show_image`. [Image preview](#display-an-image) |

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

The 12 bundled personas shape how the supervisor speaks, what it questions and when it digs
deeper. Skills supply the methods. On the first substantive request, the supervisor looks for
relevant descriptions in your installed catalog. Skill names can differ across machines.

Use `dev` to design, implement, repair or verify a change. Dev leads with the result and the
evidence behind it. For checks only, try this prompt.

> Run the project’s tests on the current revision and report each command and exit status. Leave the code as it is.

Choose `minimal` for general work with one line of chat by default. Use
`audit` for independent review, `planner` for an implementation plan, or `researcher` for
a source-backed answer. Use `multiagent` to coordinate different workstreams and `swarm` to apply
one operation across independent items. Choose `magi` for a three-perspective vote with dissent or
`judge` for a blind comparison of complete proposals. Choose `data` for quantitative evidence,
`reverser` for artifact analysis or `elite` for live red team attacks, CTF rounds, pentests and
incident response.
[Full persona guide](docs/EXPERIENCE.md#choose-a-starting-persona)

Personas can recommend tools for their work. Dev uses `find` to locate files and `code_outline`
to jump to declarations. MAGI and Judge recommend `council` for their panels. Use `/doctor` to
see which are active and what to add to a profile such as `["+codemode"]`. [Preferences by persona](docs/REFERENCE.md#persona-tool-preferences)

pi-persona adds a fixed block of text to every request, most of it tool descriptions. A persona
can drop a tool it does not need with `tools: { deny: [...] }`, which removes the capability too.
The instructions the extension adds change only when their inputs do, such as your persona,
permissions or workers, and never because time passed. That keeps a provider's cache of the
earlier text reusable; whether it is reused is up to the provider.
[Sizes in characters](docs/REFERENCE.md#fixed-context-cost)

A worker can receive a selected skill by its exact installed name.
[Skills in worker runs](docs/REFERENCE.md#multi-agent-quick-start)

Ask for a flow when a job's later steps branch or loop on earlier results, for example “find the
flaky tests, fix them, and repeat until none are left”. The supervisor also starts one on its own
when no simpler hand-off fits.
[Flows](docs/REFERENCE.md#flows)

Edit definitions in `~/.pi/agent/persona/agents/` or add an override in a trusted project's `.pi/agents/`.
Use `/persona reload` to refresh definitions. **`/persona restore` replaces installed bundled
defaults, including your edits to them.** [Configuration and profiles](docs/REFERENCE.md#configuration-and-data)

## Collaborate with another Pi

Start `pi --exocom --persona dev` in two terminals in the same workspace. In the first session,
ask Pi to name itself Ember and list its Exocom peers. In the second, ask Pi to send Ember
a review request. Use `/exocom status` for the four-character workspace code. A session in another
workspace can join with `pi --exocom=Ab0T`, using the exact code and the same machine and Pi profile.
[First exchange and task workflows](docs/COLLABORATION.md)

## Explore source code

Ask Pi to show a function from a source file. `code_outline` finds its start and end lines.
With Pi’s `codemode` enabled, a script can look up the function and read those lines in one call.

[Supported languages and limits](docs/REFERENCE.md#multilanguage-code-outline) · [Codemode example](docs/REFERENCE.md#native-codemode) · [Native search tools](docs/REFERENCE.md#native-ossearch-tools)

## Display an image

Ask Pi to show a local PNG, JPEG, GIF or WebP with `show_image`. If you ask it to analyze a screenshot,
`read` sends the image to the model and shows it in the same tool row. Herdr and basic terminals
can display it using colored cells or plain ASCII. Click the cell preview or press **Ctrl+O** to
enlarge it. If Herdr leaves blank rows below the preview, start Pi with `PI_IMAGE_PROTOCOL=none`.
[Display modes and limits](docs/REFERENCE.md#terminal-image-preview)

## Optional memory companion

Persona works without Mind. [pi-persona-mind](https://github.com/AeonDave/pi-persona-mind#readme)
requires a compatible Persona loaded in the same Pi instance. For project and persona memory,
session notes and the F10 inspector, run `pi install npm:@aeondave/pi-persona-mind`, then restart
Pi or use `/reload`.

## Documentation

[Everyday use](docs/EXPERIENCE.md) · [Tool inventory](docs/REFERENCE.md#tool-inventory) · [Reference](docs/REFERENCE.md) · [Architecture](docs/ARCHITECTURE.md) ·
[Documentation index](docs/README.md) · [Changelog](CHANGELOG.md)

## Develop

From a checkout, run `npm ci`, `npm run typecheck` and `npm test`. The native search integration
tests require `rg` and `fd` on PATH. Pi loads the TypeScript extension directly.
`npm run evals` runs the Persona Evals offline. Adding `--model <provider/id>` makes real model
calls and spends tokens. [Persona Evals](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md)

Before a release, inspect `npm pack --dry-run` and run the live `smoke:wake` check with a
provider-qualified `LIVE_MODEL`. It spends model tokens and checks that a three-worker batch
triggers one completion turn with all results and no polling. [Smoke test setup](AGENTS.md#commands)

[Contributor instructions](AGENTS.md) · [Security policy](SECURITY.md) · [MIT license](LICENSE)
