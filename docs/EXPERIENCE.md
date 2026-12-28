# Working comfortably with Pi Persona

Choose the outcome you want, describe what counts as finished, and let the supervisor coordinate
the work. You can inspect or redirect individual workers without managing every hand-off.

## Choose a starting persona

| Your request | Start with | What to expect |
|---|---|---|
| Implement, fix or check a change | `dev` | A scoped change with evidence, or a checks-only report when you ask for verification without repairs |
| Let the model choose its own approach | No persona (`/persona off`) | Keeps the available tools and workers without prescribing a method |
| Build a data pipeline, train or evaluate a model, or analyze data | `data` | Explicit grain, metric definitions, reproducible evidence, and stated uncertainty |
| Review a change | `audit` | A verdict first, then findings by impact, each tied to its source and trigger |
| Turn an idea into an implementation plan | `planner` | A handoff showing what can start, what must wait and how to check the outcome |
| Investigate a question | `researcher` | Sources, conclusions, uncertainty, and durable notes when the scope warrants them |
| Apply one operation across many independent items | `swarm` | Explicit coverage of completed, failed, and remaining items |
| Reverse engineer an unfamiliar binary or file format | `reverser` | Lab notes with exact locations and a clear distinction between observations and hypotheses |
| Handle everyday research, code, documentation, or mixed tasks | `multiagent` | Task-fit delegation, clear hand-offs, and an integrated answer |
| Choose between alternatives | `magi` | A vote from three perspectives, with the tally and dissent |
| Compare complete proposals | `judge` | An impartial verdict on an anonymous ballot, with the deciding criterion and the trade-off |
| Run a live attack, a CTF round or an incident | `elite` | Hacker shorthand, one loop per phase that loads the right skills, researches the target online and matches each claim to its proof |

For a short request, try the simplest method that meets your checks. For example,
ask for the arrival times **and** the transfer margin, not just a recommendation.
For a repair, ask which check failed before the change, what passed on the final
files and what could not run. A correct file and a completed verification are
different outcomes. If a check was refused, inspect the change before repeating
it. [See the measured examples](BENCHMARK.md).

For a decision, Dev recommends an option, explains the trade-off and says what would change
that advice. If a premise is wrong, expect evidence, the consequence and a better path. A
preference is your call. For a change, Dev considers callers, tests and affected documentation
through final verification. The depth depends on the risk; a question is not a request to edit.

If both routes are available, expect Dev to read one setting directly and to consider
`codemode` when combining several files. The next request can go straight back to `edit`.
You can see the chosen tool and any nested calls in Pi. Other personas keep their own
methods; no tool is blocked or rotated just because the previous step used it.

The same incident sounds different through each persona. For a slow checkout, Dev leads with the
cause and the check behind a fix. Data asks which customers and time window the latency figure
covers. Audit points to the exact change and the conditions that trigger the delay.

Switch with `/persona <name>` or F8 (the default shortcut). `/persona seed` installs missing defaults. Existing customized
persona files remain yours; `/persona restore` replaces installed defaults, so use it only when
you intend to discard those customizations.

After an update, restart Pi or use `/reload`. Known, untouched defaults upgrade automatically.
The former bundled `verify` profile retires on upgrade. For the same task, select `dev` and ask
“Run these checks on this revision and report the exit status of each. Leave the code as it is.”
An edited or project-defined `verify` remains your own persona. The `verifier` worker is still available.

The persona sets the priorities for the first substantive request. Its skill lens tells the
supervisor which topics to look for in the installed catalog, whatever the skills are named.
For a PHP bug at a native boundary, Dev looks for guidance on the runtime, calling convention
and regression tests. For a public API change, caller contracts and migration may matter more.
Planner prioritizes design constraints and Researcher looks for source evaluation and corroboration.
A similar name is a lead, not a match. For example, when a service moves from v1 to v4,
check the version in the project and the procedure's exclusions. A v1 guide for that service
may be less useful than a differently named v4 compatibility checklist. If neither applies,
work from project evidence rather than importing an unrelated workflow. Report a missing
requirement instead of silently substituting another skill.

Reuse applicable instructions on related follow-ups. Search again when the task, artifact or
phase needs different expertise. This is guidance, not a semantic filter. The session controls
tool access and [delegation settings](REFERENCE.md#multi-agent-quick-start) still govern write
coordination and verification.

Choose a specialist by the work shape: `reverser` for understanding an unfamiliar artifact, `swarm`
for independent repeated items, and `multiagent` for general-purpose supervision across kinds of work.
Choose model and effort per task within the current provider; on aggregators, prefer a few workers
on the supervisor's exact model instead of exploring the entire catalog.

An effective request names the intended result and its constraints. For example:

> Fix the cancellation bug. Preserve the public API and my existing edits. Delegate independent
> investigations, implement the fix, and run the relevant checks. Tell me what changed and what
> remains unverified.

For `data`, use `reviewer` to challenge an analysis and an independent query to cross-check its
results; the default `council` repair loop is for code changes, after delegated writers settle.
Production read-only is a behavioral instruction: access is governed by the available tools and
database permissions. The persona adds no connectors. For example:

> Compare weekly signup conversion: one row per eligible user, converted users / eligible users,
> Europe/Rome weeks, source snapshot as of 2026-10-25. Read only; state sampling and uncertainty,
> cross-check with an independent query, and report missing access.

## Create a persona from a request

Start with the work, including any decision that must stay with you:

> Create a project persona for weekly reporting. Compare the two KPI exports, explain
> differences in time windows and denominators, and show me disputed figures before
> anyone changes a dashboard.

With the package's skills enabled, Pi can discover `persona-authoring`. If it misses,
use `/skill:persona-authoring` followed by the request. The model drafts a regular
persona, checks it, and explains the destination and any extra resources. A draft is
not an installation. If writing is unavailable, you can still review the proposed text.

After saving, run `/persona reload`, then `/persona <name>`. Try two reports where one
excludes cancelled orders. Check whether the supervisor identifies the exclusion,
cites the rows and leaves the dashboard alone. Switch with F8 or return to neutral
with `/persona off`. [What the draft check covers](REFERENCE.md#checking-a-persona-draft)

## Choose the shortest route to a checked result

These are working defaults, not automatic routing or extra permissions. Project checks
and the user's explicit instructions still apply. A persona's usual style never excuses
ignoring the requested format.

| What changes the result? | Start here | Switch when… |
|---|---|---|
| A fact or a linked chain of lookups | Read the decisive source directly; keep dependent steps together. | Several independent files need the same calculation: batch and reduce with codemode if available. |
| A project-specific rule | Check the version and local exception. Search the skill catalog by purpose; load the matching procedure. | A different stage or risk needs different expertise. Don't reload an unchanged skill or apply a mismatched one. |
| Independent evidence | Give a worker a bounded question and an observable success condition. Group known independent questions in one batch. | The work depends on a shared live session or the merge would cost more than the investigation: keep it local. |
| A decision under disagreement | Compare the evidence first. Use a council for a genuine choice or a critique with a defined criterion. | A single missing check can settle it: run that check. A vote cannot verify an artifact. |
| A sequence of dependent actions | Use an existing strategy when it fits, or a flow for a conditional loop. | A human decision is needed: stop before it. Don't automate a new approval. |
| A slow operation | A short foreground check can finish inline. For a long job use a script for exit, a monitor for a meaningful line before exit, a timer only for a clock deadline. | The source already notifies you: don't add another wake. Headless runs can't wait for an event after they exit. |

For a long task, a useful update says what changed and why it matters. For instance,
“The test passed on r17, but the patch changed. I'm checking r18.” No command diary,
no routine status question. Report the first useful finding or a decision the operator
can still influence. Keep the final answer as short as the required evidence permits.

## Give a reviewer the evidence it needs

For a narrow check, give a fresh reviewer the exact decision, current constraints, artifact
revision and evidence locations. Include any exception that supersedes earlier instructions.
Keep the original sources available for independent checking. For example:

> Verify the fare and credit for order 147 from the two current files. Apply the corrected
> routing instruction. Check the party size and effective dates, cite both clauses, and
> report any missing evidence rather than assuming an earlier approval still applies.

A short brief is not permission to discard unresolved questions or conflicting sources.
If you cannot identify all the relevant constraints, keep the broader context. Pi's manual
`/compact` is for continuing a long conversation, not a prerequisite for each review.

## Follow the work without constant polling

Your persona is a role, not a name. Standalone work starts without a naming request.
You can ask for a personal handle at any time (`agent_name`). An unnamed session shows a
provisional suffix. In Exocom the model invents a handle on the first user or peer request
when `exocom_name` is permitted. A chosen handle survives persona switches and resume.
The supervisor supplies each worker's task-inspired label in the assignment itself, not
in a separate turn. Routing still uses the run or session ID.

For a fixed-time reminder, ask for a timer. For a file, log or system event, ask for a monitor.
For a one-shot command such as a test suite, ask to run a script in the background. Results arrive
when the supervisor is free. Keep the session open and stop work when its purpose ends. See
[timers, monitors and scripts](MONITORS.md) for examples, retained logs and limits.

Launch cards keep the submitted task available through a click or the configured expand key
(`Ctrl+O` by default). Steering cards expose the accepted message the same way. Intercom and
Exocom updates show the assigned sender name and a short body; expanded details retain routing
and trust diagnostics. A receipt confirms submission, not that the worker followed the instruction.

- **F9** opens the live panel with workers, Exocom peers and separate timer, monitor and script groups.
  Expand **Recent reviews** with Space and open a row with Enter. This read-only group shows
  up to five review results retained during this activation, newest first. The critic's verdict
  is separate from execution status. Defect counts appear only for valid checks; a missing
  final check does not resolve earlier findings. Use Intercom for full reports or saved history
  after reload. F9 and the `flow` workflow both work without the `pi-persona-flow` dashboard.
  Space or Left/Right folds a resource group; clicking its heading above the editor does the same
  in alternate-screen mode. The two views share fold state. Enter opens a resource's details;
  `x` stops a timer or program, while peers are read-only and have no worker controls.
  Queued worker rows have not started their clocks. Live supervisor asks show
  `waiting for supervisor`, not a stall; running rows otherwise show elapsed time and switch to
  `⚠ stalled <duration>` after 90 seconds without progress — a suspicion, not proof of a deadlock.
  Council parent clocks refresh on child engine events; that indicates liveness, not useful work. For the
  stall card and `/peek`, "stalled" is stricter: 90 seconds with no assistant output, tokens, turns or
  completed tool call, so a tool that only streams output (`npm run dev`, `tail -f`) is flagged too. It is
  advice only: nothing is killed. The collapsed warning shows the quiet duration; a later
  `resumed · 1 running` card records new observed progress once per reported episode, without claiming
  completion. Stall (`stalled · …`) and completion (`settled · …`) cards name their own events.
  Ordinary progress stays in the live view; periodic `check-in · …` cards are off by default
  and may be enabled with the progress check-in interval in `/persona-settings`.
  A parent is waiting only when all its live descendant branches are waiting. Enter on a group opens
  a scrollable overview of its worker legs, with separate queued/running/terminal counts, model,
  effort, activity or result preview, and known cumulative usage. Enter again opens the selected
  worker's searchable run chat, with expandable tool arguments/results and reasoning. Scrolling
  away from the end holds the reading position; End follows new output again. Recent retained
  async workers have a separate collapsed group. Escape returns to the same group selection.
  `s` sends a course correction; `/agents send <name|run-id> <message>` sends one directly
  from the editor, with current worker IDs available through autocomplete;
  `x` requests cancellation and appears only when the run can actually be stopped, marking the row
  `stopping…` at once; a stop that can't be applied says so instead of doing nothing. Escape goes
  back or closes the panel.
  Group inspection never grants controls: `x` in the overview targets the selected worker;
  stopping a whole council/flow requires selecting its stoppable root in the tree. Completed
  delegate legs stay inspectable until the batch ends, then leave together. Their bounded previews
  point to retained Intercom results. Activity and cumulative usage remain separate in worker detail;
  neither is a claim about current context occupancy.
- **`/peek`** gives a compact progress view. A quiet worker is a reason to inspect its last
  progress and current activity, not to launch a duplicate immediately.
- **Flows** have no command: ask for one, or let the supervisor start one when a job's later steps
  branch or loop on earlier results. Its row shows how many tool calls the script has made and what it is calling; the
  workers it starts hang under it. [Flows](REFERENCE.md#flows)
- **`/orchestrate <task>`** runs
  the active persona's `orchestration:` block (bundled personas declare `council:` instead, used via the
  `council` tool); both run inline and their result also reaches the
  supervisor's next turn. In the F9 list, `X` stops every running leaf agent after a
  second press that states how many. Timers, monitors, scripts and independent peers are excluded.
- **Use results before dependent work.** Interactive `delegate`, `council` and `flow` return
  a receipt. During other tool work a supervisor with Intercom can see which reports are ready
  and read one immediately with `intercom result { to: runId }`. Uncollected reports arrive
  automatically when the supervisor is idle. End the turn if only workers remain; never poll,
  sleep or set a timer to wait. Esc does not stop workers; use F9 `x`/`X` or `intercom stop`.
  Headless `pi -p` returns the reports inline.
- **Stop when the evidence is enough.** For example, if two readers independently checked the
  requested sections and the final text hasn't changed, synthesize their findings. If a revision
  changes a figure, check the affected claim and totals. Resume a worker for context or use a
  fresh reader if independence matters. This is guidance, not an automatic loop. Required
  checks, including a fresh verifier after material edits where configured, still apply.
- **Answer a waiting worker promptly.** A coaching worker may need a decision from its
  supervisor before it can finish. An unanswered question is actionable work.
- **Steering is a request.** Check the subsequent output to see whether the worker incorporated
  it. In-process workers can receive guidance mid-run; child-engine workers (including MCP/worktree
  runs) receive it as a queued follow-up. Neither promises to interrupt arbitrary tool work, and
  steering is not a substitute for ending the turn. After requesting cancellation, the stopped report
  arrives as a completion follow-up; changes already made are not undone.

Launch cards and targeted Intercom calls show the same worker alias as the live tree. A steering
receipt previews the message that was actually queued; expand it (`Ctrl+O` by default, or your
configured key) to read the full message and diagnostic run ID. Aliases are display names, not
addresses: tools still route by run ID, and duplicate aliases show a secondary ID to distinguish them.
Saved launch/control receipts keep their display names even after the runtime tracker is gone.
Council launch receipts use the delegate grammar, one short row per participant
(`melchior · opus-5 · medium`), with auxiliary roles identified. A model you have yet to
pick in the model picker reads `model pending`; expand the card for the full panel, full model
references and the current default the picker may change. Launch selections are not proof of the
effective model or effort after setup, provider recovery or Pi's effort adjustment. Later settings
changes do not rewrite history.

Wherever a worker's model appears — launch cards, the live tree, F9, Exocom peer rows — its effort
follows in full (`haiku-5 · medium`; `xhigh→high` when Pi reports a different level). An unknown
effort is omitted rather than guessed. While the model is still writing a tool call, its card is
one line, the tool name and a spinner (`delegate ⠋ preparing…`), replaced by the full card once
the arguments are complete. After three seconds of sustained updates, the same line shows elapsed
preparation time. This is not worker runtime: no launch has been confirmed. A pause of three
seconds ends that indicator; new argument activity starts a fresh count.

A truncated message includes a message id. The supervisor can retrieve its retained body with
`intercom { action: "message", messageId: "m1" }`. A worker's final report has a run id instead:
`intercom { action: "result", to: "run-1" }`. Retention is bounded and session-local, so save any
evidence needed beyond the current session as a project artifact.

For a long task, useful updates say what changed, what is blocked, and what happens next. Worker
names help distinguish concurrent work; the final answer should use file names and concrete
outcomes that make sense without remembering those names.

## Choose how to continue

- **Stay in this session:** `/compact` summarizes earlier work and keeps recent messages.
- **Carry a long investigation forward:** [`/handoff`](REFERENCE.md#handoff-to-a-fresh-session)
  asks for the decisions, reasoning, checks and unresolved issues across the session. Use
  **Ctrl+X** in the review to copy the whole draft, including edits. Esc keeps you here.
- **Narrow the next phase:** `/handoff Recheck issue KIT-382 on r18. Don't publish.`
  Review the draft before switching.
  The local draft keeps your persona, model and effort when available. `/resume` reopens
  the source for evidence or [saved worker conversations](REFERENCE.md#continuing-a-worker-conversation).
- **Work side by side:** try `/handoff Open another Pi with Dev to check KIT-382. Join my Exocom group.`
  Review the [destination and prompt](REFERENCE.md#independent-pi-windows). The other Pi is
  independent, not a worker. You need an active Exocom group only if you ask to link the sessions.
- **Change topics:** `/new` starts without a transfer. Use `/resume` to return to a saved session.

Two windows in the same directory share files, including uncommitted edits. For isolation,
prepare a worktree first and name its directory. A fresh session can still load project
instructions and applicable memory.

## Continue a task with Mind

If you use the optional Mind companion, name the current task when you continue,
especially after switching topics. For example: “Continue the Cartalume binding
proof. Which desk and how many copies for a shared desk?” While the stored memory
fits Mind's caps, every note is listed whatever the request says. Once it exceeds them,
notes that match the request take the slots first, and a bare “continue” matches little,
even if the earlier conversation is still visible. A request of fewer than three
significant words (ASCII words of one or two letters do not count) that matches no note borrows
the choice of the last request that matched; a request with words of its own is ranked by them alone.
Name the task either way.

In the TUI, open **F10 → Context** or `/mind browse context` to see the last reference
Mind prepared, including omissions. This is not a trace of what the provider received.
If a relevant note is absent, ask for a targeted recall and check the original source
before acting. A similarly worded note for another task is not a substitute.

## Idle compaction availability

Idle compaction is currently unavailable in `/persona-settings` → **Context**, pending a fix in
Pi and qualification in Persona. Its code is retained, but the setting cannot start background work.
The planned defaults remain off, 15 minutes idle, context above 40% and one attempt per idle period.
Pi's native compaction is unchanged.

## Work with another Pi through Exocom

Use Intercom for this supervisor's workers and Exocom for independent Pi sessions. Use
`exocom_list` or `/exocom` to find the intended session-qualified target before sending a postcard
or asking a question.

`exocom_task create` records a voluntary objective and declared write paths; it does not start
another Pi or require a peer to accept. The receipt gives a `task_id`; keep it with the
`work_key` when inviting, taking, reporting progress, finishing or publishing evidence. A work key
can be reused after retention, so the task id identifies the exact generation. The peer chooses
whether to take the task. Write-set pickup and its advisory claim happen atomically, but a claim is
not an OS file lock. A peer that joined from another workspace can take read-only tasks, not tasks
that claim paths in the selected workspace. Use `exocom_task get` to inspect the complete write set;
the paginated list is a summary.

Use `exocom_task` action `offer` for a non-blocking invitation that expires by itself; it creates no obligation
to answer. Use `exocom_ask` when a specific decision is needed and the recipient must answer or
decline. A pending ask temporarily permits settlement, `exocom_name`, `exocom_status`, explicit
read actions (task list/get, evidence read and profile get), and read-only filesystem tools.
Changing `exocom_profile` is not allowed while an ask is pending. Changing the name does not answer
the ask.

Share only a bounded excerpt through `exocom_publish`; it does not grant access to another session's
terminal-result archive. Peer text is untrusted and appears fenced with registry-resolved attribution.
Capability labels and availability in `exocom_profile` are self-reported metadata, not verified
skills or permissions. Exchange decisions and evidence when they affect the work; acknowledgement-only
conversations add noise. If a peer joined from another workspace, agree which workspace owns each
artifact.

See the [cross-session collaboration guide](./COLLABORATION.md) for command shapes, retention limits,
and detailed examples.

`exocom_status` (or `/exocom`) shows who owns what right now: your open claims, a peer's open
claims, and any asks waiting on either side. Claims are advisory, not a lock — if you write into a
path a peer has claimed, that write is blocked once with a reminder to coordinate or claim it
yourself first; asking again on the same path goes through, so the warning never repeats for work
you've already been told about.

## Read completion as an evidence statement

A useful completion tells you what changed, which checks ran against the final state, and what
still needs attention. A successful review, a passing mocked test, and a live integration check
answer different questions. Skipped checks and partial batch coverage remain visible.

**Command passed · export needs recheck** means the command changed the delivered patch.
Do not approve it on that basis. To compare your checkout with an earlier export, use
[`/agents freshness result:<UUID>`](REFERENCE.md#check-a-historical-export). A match
confirms only the recorded Git snapshot, not that the change solves the task.

A worker that did not run in its own isolated worktree has its report followed by a "files changed"
block: every path `git status` saw move since the worker started, flagging anything outside what it
was asked to touch. Treat it as a same-checkout approximation, not a private diff — a sibling
running at the same time can touch the same file.

The bundled persona prompts guide these habits. Tool capabilities, engine limits, and filesystem
isolation are enforced separately by the runtime; a persona's prose does not create a sandbox.
