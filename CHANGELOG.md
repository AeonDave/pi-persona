# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this project follows the version scheme
used in its [GitHub releases](https://github.com/AeonDave/pi-persona/releases).

## [Unreleased]

- `/doctor` now combines persona and general tool recommendations, including codemode, and
  shows which tools are inactive, denied or unavailable. In the TUI, `/doctor fix` previews
  safe Pi user defaults and saves only after confirmation, without calling a model.
- Telemetry reports each engine call of a delegated worker as `agent.attempt`: model, outcome,
  cause, tokens and amount, before provider fallback, council recovery or a Mind format correction
  sums them. It explains a run's total and is never added to it. Runs nobody collected and council
  members are covered too. No prompt, output or error text is included. pi-persona-flow versions
  without support for the event ignore it.
- A worker in a child process (worktree, MCP) keeps its provider when a router names models with a
  slash, such as `openrouter/vendor/model`. Its result, saved conversation and telemetry named
  `vendor/model`, so a later `resume` could look for the model on another provider.
- Orchestration rows get a new ID after a reload instead of reusing one from the same telemetry log.
- On Windows, a start after a crash could report that another Pi was publishing telemetry for the session
  and omit the notice of lost work, because the system had given the old Pi's process ID to another program.
  Telemetry now tells the two apart when Windows reports that the other program started later. Sessions
  that crashed with 3.2.1 or earlier are not covered.
- A worker with its own tool list that includes `read` or `bash` may now also call `skill_search` when an
  installed extension provides it. Skill Optimizer then sends it a short skill list instead of every
  description: with 448 skills, the list in a scout's prompt went from about 156,000 to 11,000 characters
  ([measurement](docs/EVALS.md#short-skill-list-for-workers--2027-01-02)). Persona does not add it when the
  persona or the agent denies `skill_search`, or when skills are assigned. Without such an
  extension nothing changes. With one, workers of this kind saved by an earlier version cannot be
  resumed: start a new one.
- The reminder after a failed hand-off no longer says that no useful work landed. In `pi -p` that was false
  when only part of a batch or `map` failed. It now says to keep finished parts and dispatch again
  everything else: parts that failed or never started, or the whole call if it was refused before launch.
- The [benchmark report](docs/BENCHMARK.md#long-reading-jobs-can-it-finish--2027-01-02) adds a long reading job. With
  Terra, Dev finished 16 of 16 sessions and plain Pi 9. Pi with its example subagents also finished all 16.

## [3.2.1](https://github.com/AeonDave/pi-persona/releases/tag/v3.2.1) - 2026-12-29

- Council distinguishes an unavailable panel, invalid settings and a malformed profile.
  It shows when to supply a roster, override parameters or repair the definition.
  Team hints reflect permissions and apply to method switches, not to restating the
  active method. Worker permissions and launch behavior are unchanged.
- Draft checks flag display labels that conflict with commands and workers excluded
  by effective delegation rules. Explicit critic-loop actors replace their roster seats.
- Updated the [benchmark report](docs/BENCHMARK.md) with the causes of incomplete
  file tasks, delegation costs, reference specificity and the limits of the comparisons.

## [3.2.0](https://github.com/AeonDave/pi-persona/releases/tag/v3.2.0) - 2026-12-28

- Include the [current benchmarks](docs/BENCHMARK.md) with the package. Separate correct artifacts, verified completion and the cost of failed attempts.

- `/persona` now prefers an exact name to a display label. An ambiguous label leaves the
  current selection unchanged. Draft checks flag conflicting labels, invalid panel sizes,
  defect-review bounds, missing fallback workers, invalid map ownership modes and stray
  spaces in permission lists. A council named `@orchestration` no longer opens the
  automatic strategy's model settings.
- Keep eligible agents and complete teams visible when Pi deselects `delegate` but
  `council` can still use them.
- Fix a false reply failure when both Exocom peers temporarily lose bus access on a
  persona switch. The original receipt checks still apply; no message is resent.
- A failed rejoin after reload keeps queued messages until the original deadline.
  If a sender reloads and its registered route changes, reject an old reply before sending.
  Exocom no longer accepts a name that becomes empty after normalization.
- Warn about nested selector lists without rejecting quoted names. Suggest an explicit
  council roster when the default panel is unavailable.
- Fix checkout benchmarks to recognize complete paged reads, count native read failures
  separately from proposal refusals, time evidence only on admitted requests and
  balance trial order within each scenario.

- Omit worker-launch declarations when a persona has no eligible worker. Restore them
  on the next eligible request, without changing permissions or saved runs.
- Hold accepted Exocom postcards briefly when a persona switch disconnects the peer bus.
  Rejoin on the same branch within five minutes. Surface expired deliveries and interrupted
  questions or waits without sending their contents to a denied persona.

- Draft a custom supervisor in ordinary language with the optional `persona-authoring`
  skill. A direct write to a staging file ending in `.persona.md` checks the submitted
  definition against the loaded catalog without installing it.

- Start work without a compulsory standalone naming call. A session joining Exocom still
  chooses a handle when needed. Workers get task-related names in the assignment itself.
- With no persona selected, including after `/persona off`, show available workers without
  prescribing delegation or direct work. A selected persona guides when to involve help.
  Remove Minimal from the bundle; user files are not changed.
- Stop telling the supervisor to end its turn for a wake that only a background memory
  companion or a joining Flow can receive.

- Add experimental [`/target`](docs/REFERENCE.md#target-mode) in TUI and RPC. Observe an exact
  Bash check and let the supervisor request a bounded reassessment with `target_continue`.
  A new observation can earn a fresh look after an ordinary tool error; repeated reminders
  do not count as progress. No answer suffix, automatic retry on failure, judge or restart.

- When an error brings Pi down, scripts, monitors and workers in their own process end with it. If Pi is
  killed outright, a command that was running can still finish on its own. A worker in its own process on
  Linux and macOS stops its command in that case too. On Windows with Git Bash, a program started by a
  compound command (`bash job.sh; echo done`) can outlive any stop, including an ordinary close.
- After a crash, the next start tells the model which workers, timers, monitors and scripts are gone. It
  used to wait for results that could not arrive. After any close, it also says that a command may still
  be running.
- Flow no longer shows workers and tools of a crashed session as running once you resume it.
- The message after a restore states what was lost and leaves the next step to the model.

- Shorten seven tool declarations without changing their accepted fields or grants.
- Keep the first diagnostic without displacing the last recognized failure in the original
  script or monitor tail when both fit. Fold repetitive progress and passing test rows
  where the original is retained, including direct native shell
  results that Pi has already saved to a file.

- A successful codemode script now reports failed or cancelled edit/write positions even
  when it discards the results. Clean batches and nested tool values stay unchanged.
- Repeated delegation reminders no longer reprint unchanged worker and model lists.
- Intercom rejects misplaced worker tasks before acting. A failed steer can point to
  the saved conversation, and report errors distinguish page offsets from listing cursors.

## [3.1.1](https://github.com/AeonDave/pi-persona/releases/tag/v3.1.1) - 2026-12-26

- Long sessions keep accepting worker reports instead of warning on every launch after 128
  results. The latest 128 reports or 8 MiB remain available through `intercom`, including
  after reload. Older entries stay in Pi's session file until you delete the session.
- Target Pi 1.12.0. Its `bash` timeout fix applies to workers without a change here, and
  Pi's patched `semver` replaces our development override.

## [3.1.0](https://github.com/AeonDave/pi-persona/releases/tag/v3.1.0) - 2026-12-23

- Charts and data structures in the conversation, without having to ask. Where a picture explains
  better than words, the model writes a short `viz` block and Persona draws it: line, scatter,
  bar, histogram, box plot, heat map, arrays with pointers and bit layouts. Formulas, trend lines
  and statistics are computed by Persona, not by the model. Line and scatter plots use native
  graphics in Kitty, Ghostty, WezTerm and iTerm2, and characters everywhere else on Windows, Linux
  and macOS. No tool or dependency is added.
- Fix `flow` scripts that use `args`: Claude models sent the object as text, so its fields were
  missing. A JSON object now arrives as an object either way, and other values are refused before
  the script starts. The expanded card also shows the `args`.
- Sharper image previews on terminals without graphics: twice the horizontal detail in the same
  space. Previews are also larger on every terminal: up to 12 rows, or 28 when expanded, and 80
  columns. An empty locale variable no longer hides a UTF-8 `LANG`.

## [3.0.0](https://github.com/AeonDave/pi-persona/releases/tag/v3.0.0) - 2026-12-22

- **Breaking:** Persona now requires Node.js 26 or newer. Local development and both CI
  platforms use the Node 26 line from `.node-version`. Pi's own minimum is lower.
- Ordinary delegates now cache their first turn and make room automatically, oldest first.
  Cache pressure no longer interrupts the operator with transcript quota warnings. Use
  `retain: true` to request a save. Successful resumes, worktrees and previously saved
  conversations stay protected. Terminal report storage is unchanged.
- Clean expired worker transcripts on session start and daily while Pi is running, including
  closed sessions in other projects under the same Pi profile. Keep active writers, uncertain
  ownership and retained worktrees safe.
- Clean up after sessions deleted in Pi: their worker storage goes after seven quiet days.
  Prompts, handoff drafts and empty worktree directories stranded by a killed process go
  after one day, and Exocom scopes nobody joined after seven. `/doctor` lists isolated
  worktrees still on disk; Persona never deletes unapplied work on its own.
- `intercom conversations` no longer lists expired workers whose transcript is already gone.
  An isolated delegate that never started releases its transcript slot immediately.
- A crash can no longer block continuation with an ownerless lock on filesystems without hard
  links, or make a conversation impossible to forget. Worker storage from before 1.20.1 opened
  through a path alias is no longer read; those conversations expired weeks ago.
- Target Pi 1.11.0. Nested project instructions follow its file paths: a leading `@` and
  Unicode spaces are part of the name, so `@types/` and `types/` have separate guidance.
- Select skills by task, version and exclusions rather than a similar name. Five bundled
  workers no longer recommend the nearest substitute when a required skill is missing.
  Custom copies are preserved. Explicit worker skill names still resolve exactly.
- Catalog lookups no longer trigger routine delegation reminders, including successful
  setup-only calls through native codemode. Mixed work and failed nested calls still count.
- Long tool preparations show elapsed seconds on the existing line, not an extra update.
  Batch delegation reuses field descriptions without changing grants or required briefs.
- `/handoff [goal]` prepares an editable prompt for a fresh Pi session. Without a goal it
  covers the session's work across phases, including decisions, failed approaches and evidence.
  Confirm one model request, then review the draft. Ctrl+X copies all edits without switching.
  A local handoff keeps the selected persona, provider, model and effort when available,
  without changing `/new` or saved preferences. The draft is never sent automatically.
  The source stays available through `/resume`.
- A `/handoff` goal can request one separate Pi window without closing the source. Review
  the destination and draft; choose **Submit now** only to start work immediately. Linking
  to an already active Exocom group is optional.
- Development benchmarks now report acceptance, time and catalog cost together, with
  separate comparisons for fresh and reopened projects.
- Dev prefers a direct read or edit for simple changes and codemode for batches or
  aggregation when both routes exist. No tool, permission or activation changes.
- Tell a busy supervisor when a batch is ready to read, without polling or starting
  a new model turn. Uncollected results still arrive on idle. Multiagent now weighs
  follow-up work against risk and current evidence, without requiring another round.
- Show up to six `codemode` image attachments in one compact strip on cell terminals.
  Avoid duplicate native image rows for reads and blank Kitty reservations in Herdr
  when graphics detection is automatic. Explicit native graphics settings still win.

## [2.0.0](https://github.com/AeonDave/pi-persona/releases/tag/v2.0.0) - 2026-12-16

- Dev recommends a course of action, challenges mistaken assumptions with evidence and
  keeps responsibility for testing and documentation when delegating. No change to grants
  or delegation policy.

- Warn about known report and conversation storage limits before launching work. Check
  them independently and keep settlement authoritative. No new quota or automatic eviction.

- Separate worktree command status from the exported patch verdict, including in compact
  settlements and reopened reports. `/agents freshness result:<UUID>` compares the current
  trusted checkout with the recorded Git export without rerunning the verification.

- Rework Elite for live operations: red team attacks, pentests, CTF rounds and defense while an
  incident is running. One loop per phase loads the relevant skills, researches the product, version,
  CVE or alert online, and matches each claim to its proof. A red ladder and the blue, purple and
  delegation procedures replace the earlier descriptive prompt. Elite sets no scope, limits or
  approvals of its own.
- Build the Mind review worker without a memory owner, so a loaded Mind no longer adds its
  memory block to that worker's prompt.
- Add a development-only `semver` 7.8.6 override for GHSA-rfgr-cjwv-66j6, which the host's
  pinned 7.8.5 is affected by.
- Keep a saved in-process worker resumable after a changed skill or prompt is rejected
  before inference and the original configuration is restored.
- Keep the session start in the system prompt. Send coarse age with the existing
  clock message so time passing alone no longer patches the prompt.
- Shorten the supervisor brief and tool descriptions. With no agents installed, omit the
  delegate and council declarations until seed or reload. Keep Flow and Intercom available
  under their existing grants, without a separate activation call.
- Serialize the fixes in the Flow example so multiple findings can concern the same file.
- Do not repeat the hidden naming request after a failed naming call in the same tool loop.
- Stop in-process workers during prompt preflight or context preparation. Prevent queued
  steering from triggering another model request after cancellation. Wait for the prompt to
  settle before reporting a saved transcript quiescent, within the existing shutdown deadline.
- Reject empty drafts before calling a critic, preserving the previous review on an empty
  revision. Under fresh verification, refuse a new delegate writer while a verifier is active.
- Withhold worktree exports if the checkout loses its identity or Git registration during
  patch capture, including after a successful command. Compare filesystem IDs at full precision.
- Show recent critic verdicts and optional defect counts in F9. Publish the same summary on
  terminal council telemetry for read-only viewers, without report content or references.
- Retry exclusive Exocom ledger lock creation when Windows briefly denies access during
  handoff. Disjoint claims no longer fail on the first sharing violation. Persistent errors
  still fail within the existing lock retry budget.
- Require actual worktree changes for requested verification. Text-only proposals cannot pass
  a check on an unchanged checkout. Report the Git base and patch hashes before and after
  the check, and flag changed exports in saved result summaries. Withhold cancelled exports,
  reject checks that replace the entire input patch and prevent project-only shell grants.
- Add a development-only [Persona Evals instrument](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md)
  (`npm run evals`): an offline baseline with scorer controls and an opt-in comparison against
  plain Pi, `--recovery` for claim and citation changes from one checkpoint, and `--review` for
  solo and paired judgments scored against a fixed key. `scripts/second-review.ts` replays the
  second-review study offline. Inference stays offline unless requested with `--model`. The closed
  pilots and their decisions are recorded in the guide.
- Add opt-in defect tracking to `critic-loop` for text drafts. Revisions target open
  issues, fixes require quoted evidence and later reviews can reopen them. Intercom
  shows changes by round with links to retained draft and critic reports.
- Make the critic loop own its review status. Distinguish approval from exhaustion, cancellation
  and an incomplete review, and keep the ruling visible alongside its status. Intercom
  preserves the review outcome and round count separately from execution status in
  live results, saved listings and paged reads after a session is reopened. A stop during
  initial generator teardown now cancels the loop even if the generator reports a timeout.
- Check tool output schemas before resuming a worker. Adding, removing or changing a schema
  stops the resume before inference and preserves the saved conversation. Reordering keys is safe.
- Pin the Pi catalog banner and video to the package version. Check the packed resources and
  verify the release archive against `SHA256SUMS` on GitHub.

## [1.21.2](https://github.com/AeonDave/pi-persona/releases/tag/v1.21.2) - 2026-12-12

- Target Pi 1.10.0. A flow waits for a connecting or reconnecting tool when Pi reports its
  namespace as pending, even for computed names. Unused branches no longer delay launch.
- Keep nested project guidance active when Pi loads one shared instruction file through
  two paths, such as a Windows directory junction.
- Give each bundled persona a distinct voice, criteria for deeper investigation and topics for
  skill discovery. Keep discovery guidance shared. Elite retains its offensive security,
  pentesting and lab methodology alongside incident response, detection validation and hardening.
- Keep configured verifiers and council members visible in delegation reminders even when the
  persona describes their roles without naming them.
- Recheck the previous profile before removing its migration backup. If an editor modified the
  old file during installation, keep the changed copy and report where to find it.
- Make terse hacker shorthand Elite's default for chat updates and short answers. Formal reports
  retain the level of detail their audience needs.
- Add `minimal`, a generalist persona that selects skills by task and keeps reasoning notes and
  replies short while preserving the evidence and exact details.
- Honor cancellation before launching a child process or arming a timer. Keep a saved worker's
  transcript locked if cancellation during startup leaves shutdown unconfirmed.
- Count usage from complete child events even if the next line exceeds the stream limit.
- Keep worker addresses usable across Intercom and peer messaging, including when names
  overlap or a sender finishes before the recipient reads its message.
- Reject a flow's oversized batch before starting any worker. Preserve partial output when
  stopping a pair and cancel outstanding workers if the entire strategy throws.
- Skip closed Exocom questions and invitations, and prevent a late notification from
  repeating an answer already collected by `exocom_wait`.
- Allow Exocom answers in Pi's `codemode only` mode while keeping nested writes and
  new delegations blocked until the question is settled. A session that excludes
  `exocom_answer` stays out of the peer pool.
- Report incomplete installs in `/doctor` and retry incomplete first-run seeding on the next startup.
- Keep delegation, team, background job and Exocom guidance in sync with the tools and workers available in Pi.

## [1.21.1](https://github.com/AeonDave/pi-persona/releases/tag/v1.21.1) - 2026-12-11

- Dev selects skill guidance for the affected component and engineering task. The bundled
  personas now report in a style suited to their work, including concise technical updates from Elite.
- Qualify Pi 1.9.1, including its model identity section and Windows MCP shutdown fixes.
  Update the development-only `minimatch` override to 11.0.12.
- Child workers now open Pi's native MCP connections only when the agent or task requests
  `mcp: true`. A task can turn off its agent's default, and the supervisor's `--no-mcp`
  applies to every child.
- Check delegated tool patterns against the persona's permissions before launch. The child
  and in-process engines now interpret allowlists and exclusions consistently.
- Keep model candidates in their own prompt section so model and catalog changes can reuse
  the delegation brief. `/doctor` reads the running Pi version directly from its SDK.

## [1.21.0](https://github.com/AeonDave/pi-persona/releases/tag/v1.21.0) - 2026-12-10

- **Fixed: Pi's own prompt sections now reach the model when pi-persona is loaded.** pi-persona used
  to replace the whole system prompt every run. Because it loads before Pi's builtin extensions,
  that dropped their sections: in codemode `only` mode the model lost the list of tools its scripts
  can call, and the MCP server list never arrived. Changes to the persona's text could also
  invalidate the cached prefix. The persona, its guidance, the session clock, the
  delegation brief and the Exocom peers are now separate prompt sections (`persona`,
  `persona_runtime`, `persona_clock`, `persona_delegation`, `persona_exocom`,
  `persona_exocom_pending`). Pi records changes as patches. On models that accept
  mid-conversation system messages, this lets Pi preserve the earlier prefix.
- **Changed: a `replace` persona now works like Pi's `SYSTEM.md`.** Its body opens the prompt in
  place of Pi's default preamble, tool list, rules and docs; project context, skills, the working
  directory and every other section now stay. A blank body no longer empties the prompt.
- **Changed: a mandated orchestration's ruling stays in the conversation.** It arrives as a hidden
  message with the turn it was run for, rather than in that turn's system prompt only, so later
  turns can still refer to it. The report is clipped to the completion limit; the saved result it
  names holds the rest, and the clipping note no longer says so when nothing complete was saved.
- **Fixed: a request queued behind a busy turn gets its own ruling.** A message typed while that
  request's orchestration was running used to start first and receive the ruling meant for the
  queued request. The replayed request now carries its ruling with it. Its `details.task` holds the
  request alone, which its card shows. Update pi-persona-mind to 0.9.10 with this release: earlier
  versions read the whole message, ruling included, as the user's request.
- **Fixed: a long report with few or no line breaks is clipped, not emptied.** Completion reports
  over the size limit were cut at line breaks only, so a single long line (minified JSON, for
  example) arrived as nothing but the truncation note. The report now keeps its beginning, cut
  mid-line when it has to.
- **Removed: the spine prompt layer.** It was off by default. Agent bodies and the always-on
  evidence guidance carry the worker rules, and Pi's own `APPEND_SYSTEM.md` is the place for a
  user-wide supervisor addition. `PI_PERSONA_SPINE`, `PI_PERSONA_SPINE_LEGS`, the two matching
  settings rows, the `spine: false` frontmatter key and the seeded `spine.md` / `spine.worker.md`
  are gone. A saved spine preference is ignored and dropped on the next settings write; a
  `spine:` key in a persona or agent file is ignored; `spine.md` files left in the agent directory
  have no effect and can be deleted. A saved worker conversation started before this release can no
  longer be continued, because its stored fingerprint covered the spine setting: start a new worker,
  and use `intercom forget` to clear a retained worktree that may still hold unapplied changes.
- **Changed: requires Pi 1.9.0.** The supported host moves from Pi 1.8.0 to 1.9.0, and `/doctor`
  reports an older host as below the floor. Native idle compaction stays blocked, because the
  overlapping-cancellation defect still reproduces on 1.9.0.
- **Fixed: a child-process leg with no model of its own now runs on the session model**, as an
  in-process leg already did. This covers `PI_PERSONA_ENGINE=child`, worktree and `mcp: true` legs.
  The child used to choose its own initial model, so it took the saved default rather than the
  model the session was using. On Pi 1.8 and 1.9 that choice could also come up empty while an
  extension's provider was still being set up, and the leg failed with "No models available"
  (earendil-works/pi#8810). The child now receives the session model as an explicit `--model`.
- **Changed: `flow` now runs a script the model writes.** For work whose steps depend on each
  other, the supervisor writes a short JavaScript script that calls its tools, waits for workers,
  and branches or loops on their results. It runs in the background and reports once. Any tool
  the persona can call is available as `tools.<name>(args)`, under the same permission checks;
  `tools.delegate` and `tools.council` wait for their workers. The script runs in a sandbox with
  no files, network or timers, and at most 256 tool calls. A refused or failed call is a value
  (`ok: false`), and a running flow is not cut off by an Exocom ask that arrives later. The
  per-turn guidance says when a flow earns its place beside `delegate` and `council`. Scripts run
  on `quickjs-wasi` 3.6.2, a new runtime dependency (WebAssembly, loaded on first use, the version
  Pi pins). See [Flows](docs/REFERENCE.md#flows).
- **Removed: flow files, checkpoints and approved plans.** `flows/*.flow.json`, the `/flow` and
  `/plans` commands, `gate` checkpoints, saved plans, flow resume and persona
  `orchestration: { mode: flow }` are gone. A persona file that still sets that mode is reported
  when definitions load. Ask for a flow in your own words instead; when a decision is yours, the
  supervisor asks between two flows. `flows/*.flow.json` files seeded into your persona directory
  have no effect and can be deleted.
- **Removed: the worker tool `read_result`.** Only flow phases granted it, to page through an
  earlier phase's report. A script now passes a worker's answer on as a value. The result archive
  and `intercom result` are unchanged.
- **Changed: fewer tools and shorter tool texts.** A supervisor's request is about 6,700
  characters shorter (about 7,400 when joined to Exocom), with these changes:
  - **Removed: `monitor`'s `mode`.** `monitor` wakes on stdout lines only. To be woken when a job
    exits, use `script`; a call that still passes `mode` is refused with that advice. A persona
    that grants `monitor` without `script` needs `script` for that wake.
  - **Removed: `intercom inbox`.** A worker's messages and questions already reach the supervisor
    on their own. A burst of blocking questions now arrives in whole batches instead of being cut,
    and `intercom message { messageId }` also reads a message that is still pending.
  - **Removed: `exocom_decline` and `exocom_offer`.** `exocom_answer` with `ok: false` declines an
    ask, with the reason as `evidence`; `exocom_task { action: "offer" }` sends an offer. Joining
    Exocom now needs a callable `exocom_answer`, and a persona that allows `exocom_task` can
    offer: a deny of `exocom_offer` no longer applies. A persona file that names either removed
    tool should name its replacement.
  - The `delegate`, `council`, `intercom`, `monitor`, `script` and `models` descriptions are
    shorter. Each rule they dropped is still stated once: in a parameter, in the per-turn
    guidance, or in the error the call returns.
- **Added: a run budget for each flow.** The workers a script starts share the fixed limits of any
  other run: 64 runs and 1,000,000 tokens. A launch past the budget is refused as that call's
  result (`ok: false`); workers already running finish, and the script returns what it has.
- A session joined to Exocom is no longer offered `agent_name`, which refused every call there;
  `exocom_name` names it. The tool returns when the session leaves Exocom.
- The session-wakes guidance names `script` for a background job that should wake the supervisor
  when it exits.
- A worker's clarifying question now wakes the supervisor with "needs an interview", not
  "needs a interview".
- Give one council member a longer idle window with `timeoutMs` on its roster entry
  (`teams.yaml`, a council call's `members`, or an inline actor). The timeout message already
  named this setting; it now exists for those runs.
- Shorten the `delegate` tool schema by about 2,800 characters per request. Each worker field is
  described once and applies to `tasks[]` entries unchanged. With the changes above, a `dev`
  supervisor's first request is about 8,300 characters shorter than in 1.20.6 (about 9,300 when
  joined to Exocom).
- Refuse nested project instruction files over 200 KiB with a message that says how to repair
  them, instead of asking for a read that cannot complete. Parallel edits in one request no longer
  displace each other's guidance.
- Conversation storage: a crash cannot leave a lock without an owner, admission reads the session
  file once however many leftover transcripts it reclaims, and a settled turn waits briefly for a
  peer window instead of losing its saved conversation.
- When another process holds a session's claim, the error names the marker file and process id.
  A leftover marker costs one long wait per archive (results, monitor or script log), not one per
  archived run.
- Restore bundled personas and agents on filesystems without hard links.
- Stopping an `mcp: true` worker before its first turn no longer reports an authentication hint,
  and a stop that arrives during shutdown no longer relabels a finished worker.
- A worker that runs as a child process (`mcp: true`, `isolation: worktree`,
  `PI_PERSONA_ENGINE=child`) is no longer reported as failed after a long run. Pi repeats the whole
  run on its last output line, and any line over 1 MiB was treated as stream noise: a run of about
  a hundred turns ended with "agent emitted an unterminated line" after it had answered. A line
  that declares an event type the engine does not read is now skipped at any size, and one event it
  does read may be up to about 32 million characters, enough for a tool result that carries images.
- The `delegate · N legs` header of a fan-out no longer shows "stalled" while its legs wait for a
  concurrency slot. A header runs nothing itself: a quiet worker is still flagged on its own row and
  in a folded header's `1 stalled` count.
- A contract file whose bound (`min`, `max`, `minLength`, `minItems`, `maxItems`) is not a number
  is reported as `must be a number`, not `must be finite`.
- `/doctor` no longer lists spine or flow files, and its run-limits line names the budget each
  flow's runs share.

## [1.20.6](https://github.com/AeonDave/pi-persona/releases/tag/v1.20.6) - 2026-12-04

- Update to Pi 1.8.0. Inline scripts and worktree verification now execute the complete command
  on Windows Git Bash, including quoted and multiline commands.
- F9 recognizes xterm and Kitty keyboard shortcuts in the worker list and conversation viewer.
  Holding or releasing a stop key cannot confirm a group stop when the terminal reports those events.
- Set a project's initial persona with `piPersona.defaultPersona` in Pi's `.pi/settings.json`.
  Pi applies its project trust and settings precedence. `--persona` and `PI_PERSONA_DEFAULT`
  still take priority.
- Keep user and bundled definitions available when Pi declines project trust. Persona skips
  that workspace's personas, agents, teams, flows, contracts and presets.
- Show image attachments from `read` as ANSI or ASCII in Herdr and basic terminals, including
  when reopening a session. The preview uses the image already returned to Pi.
- Add an optional operator note when approving a plan. The note follows the plan into dependent
  work or a fresh session opened with `/plans`.
- Start a flow phase when its own inputs are ready. Independent work can overlap between approval
  checkpoints, and reports keep the phase order from the flow file. On resume, downstream results
  are reused only when the journal also records the prerequisites and approvals that produced them.
- Read a saved delegate's conversation in F9 after a reload, including retained turns from before
  a continuation.
- Use `nextOffset` from `read_result` and `exocom_list` in codemode scripts. Each returns a
  structured page, with quoted report text or qualified peer addresses respectively.

## [1.20.5](https://github.com/AeonDave/pi-persona/releases/tag/v1.20.5) - 2026-12-02

- Pass process-fixture data as arguments rather than interpolating it into executable test code (CodeQL alerts #17–20).
- Script and monitor result reads no longer repeat the captured diagnostic tail. Reading a log does not consume its queued completion.
- Routine delegation reminders pause while supervised workers are active; temp-only shell jobs can run alone without invented repository write sets.
- Critic-loop reports whether the last review requested revision or rejected the draft. Failure reports retain partial output without prescribing a model switch.
- Update vulnerable transitive dependencies in the Pi 1.7.0 development environment. This does not patch the user's installed Pi host.

## [1.20.4](https://github.com/AeonDave/pi-persona/releases/tag/v1.20.4) - 2026-11-30

- Fix native edits getting stuck in worktrees with a nested `AGENTS.md` larger than 8 KiB.
  Pi can read the guidance in pages and then edit files in that scope. You can also repair
  the instruction file itself while following any applicable parent or override instructions.
- Deep worktrees, long paths, and directories inheriting more than four instruction files now
  use the same read-before-edit checks as other directories.

## [1.20.3](https://github.com/AeonDave/pi-persona/releases/tag/v1.20.3) - 2026-11-30

- A plan checkpoint can carry the approved objective and plan into a fresh Pi session or save
  them for tomorrow. Use `/plans` in the same workspace and profile to pick one up.
- A separately selectable extension discovers nested project instructions and requires them to
  reach the model before a native edit or write. It respects workspace trust and Pi's context-file settings.
- The foreground-wait guard recognizes compound sleep durations and simple command chains while
  background workers are running.
- Bundled personas declare preferred tools. The TUI can suggest the exact additions to
  Pi's `defaultTools`, and `/doctor` shows the active persona's preferences.
- Switching away from a persona restores the tools it changed. A deny-only persona now filters
  the session's active tools, so switching personas keeps previously inactive shells and tools off.
- Pi codemode scripts can filter `code_outline` symbols and pass their line ranges directly to
  `read`. Scripts that parsed outline text should use the returned object's `symbols` array.
- Interactive startup can point out native search tools or Windows PowerShell left inactive by
  a `defaultTools` list such as `["+codemode"]` and show which entries to add.
- Personas consult the installed skill catalog for each new task using the profile's own priorities.
  Planner and Researcher start directly, and Audit gathers independent first reviews.
- Dev supports checks-only requests. It replaces the bundled Verify persona while preserving
  customized profiles and the verifier worker.
- Swarm passes each declared write set to its worker and reports failed verification at the run level.
  Judge retains a lone proposal unjudged and reports coverage for partial panels.

- After compaction, the supervisor receives outstanding worker and question IDs even when a
  persona or Mind supplies a custom system prompt. A retry uses the latest worker state.
- Isolated workers preserve Git patch content, including trailing whitespace. If the text cannot
  be exported losslessly, Persona keeps the checkout and reports its recovery path.
- F9 protects a newly selected job when the previous selection disappears between screens.
- A disconnected worker can finish a peer lookup. A broker that accepts a connection but never
  acknowledges registration can no longer hold the lookup open indefinitely.
- Exocom preserves the last complete claim when a journal repair fails and bounds the time spent
  releasing claims when the ledger is unavailable at shutdown.
- An explicit council roster overrides a persona's inline members. Changing to a strategy that
  declares its own default team selects that team.
- `/flow <name>` previews each phase, its team, dependencies and approval checkpoints. Adding a task runs it.
- Flows reject malformed dependencies and checkpoint flags. An unknown strategy or team, or an
  invalid required strategy parameter, identifies the affected phase before model selection.
- A worker can request an idle window longer than Node's maximum single timer delay. A slow session
  shutdown can no longer turn a completed in-process run into a timeout.
- Timeout diagnostics preserve the error observed before cancellation. Idle failures also identify
  open tools. `delegate` shows the default idle window and catches a batch
  timeout placed at the top level before any workers start.
- Failed worker rows and F9 show the cause beside the worker's name. Expand a failure card for the
  original engine diagnostic. Failed councils, flows and delegate batches keep partial results
  available, and operator-stopped batches are labelled `stopped`.
- Expand a timer, monitor or script launch to read its reminder, command arguments or inline code.
  Model searches with results show the configured expansion key. Granted result pages show their
  range, truncation status and a quoted excerpt before the full protocol receipt.
- Intercom replies identify the asking worker. Exocom message cards let you read the full outgoing
  message, question, answer or reason for declining. Batched updates keep each sender with its text.
- Persona now requires Pi 1.7.0. The supervisor, workers and Exocom use the profile selected by
  `pi --agent-dir`, even when a shell also exports `PI_AGENT_DIR`.
- Worker totals and strategy token budgets include model usage reported by tools such as
  codemode image generation and classification.
- Workers point to the active profile's `models.json` when Pi reports a problem loading it.
  Child-process diagnostics keep private configuration excerpts out of worker reports.
- Terminals that display Pi's program status show a flow's Approve/Reject checkpoint as a permission request.

## [1.20.2](https://github.com/AeonDave/pi-persona/releases/tag/v1.20.2) - 2026-11-25

### Fixed

- A worker continuation rejected before its first model request can now keep its last successful
  transcript available for another attempt. For newly saved workers, the rejection identifies
  which part of the tool, skill or prompt configuration changed.

## [1.20.1](https://github.com/AeonDave/pi-persona/releases/tag/v1.20.1) - 2026-11-24

### Fixed

- Resuming the same Pi session in two windows with Exocom enabled now leaves the first window's
  claims, pending questions and tasks intact. The second window explains how to join as a separate
  peer. Taking over the connection after the first window closes no longer replays its queued messages.
- Two windows sharing a saved session now reserve distinct worker IDs. A window with older history
  cannot discard a newer continuation or its retained worktree. A child worker that survives its
  supervisor keeps its transcript while it writes. Terminal results, monitor logs and script logs
  share their respective on-disk budgets across windows. Concurrent shutdowns preserve both windows'
  interrupted-work reports for one notice on restore.
- A duplicate telemetry writer leaves the active stream and event numbering intact. Concurrent
  shutdown callers wait for the same final write. A settings writer keeps its lock while it is alive.
- A rejected child-broker listener leaves the first supervisor's subscriptions and socket intact.
  On Unix, closing the old listener preserves a successor that has already bound the address.
- Concurrent flow runs preserve each other's checkpoints. An identical flow, task and project already
  running is reported before another phase starts. Approvals apply to the output that was reviewed.

## [1.20.0](https://github.com/AeonDave/pi-persona/releases/tag/v1.20.0) - 2026-11-23

### Security

- A `council` call can no longer hand an inline member, or an inline actor such as `params.judge`, tools
  the active persona is denied. The call-time rule that already refused this for `delegate` now covers
  `council`; members that only name an agent are unchanged.
- A flow name containing a path separator, `..`, `:` or NUL is reported as an unknown flow, so the `flow`
  tool, `/flow` and a persona's `orchestration:` cannot load a `*.flow.json` from outside the bundled,
  user and project flow folders.
- The cross-process broker no longer accepts a `reply` frame. No worker ever needed one, and any process
  connected to the session's pipe could use it to answer another worker's pending question as the
  supervisor.
- A worker can register with the cross-process broker only with a one-shot token the supervisor generates
  for it and passes in its environment (`PI_PERSONA_BUS_TOKEN`). Before, any local process that knew a
  worker's handle could connect to the session's pipe or socket and claim it. The host, not the worker,
  now decides the worker's label, run group and peer opt-in, so a worker can no longer present itself as
  another one. It also enforces who a worker may reach (the supervisor, or one-way progress to an opted-in
  peer of its own run), the 8,000-character message limit and a 64 KiB limit on a worker's frames.
  Every failed registration gets the same `authentication failed` answer. The worker removes the
  token from its environment once read, so the commands it runs never see it. The token stops another
  local process from claiming a handle; it does not protect against a hostile worker.
- On Linux and macOS the broker socket now lives in a private (0700) directory under the system temp
  directory, `pi-broker-<hash>/`, instead of the persona directory under your home, and is closed to other users. A
  directory that is a symlink, a file or owned by someone else, or a socket path longer than 103 bytes (a
  long `TMPDIR`), fails the broker start like a bind error:
  workers launch without a bus, and `/doctor` shows `broker: failed`. Leftover `broker-*.sock` files from
  earlier versions are not removed. The Windows pipe name is unchanged.

### Changed

- Requires Pi 1.6.0. Pi 1.6.0 made a component's `render()` output read-only and cached; pi-persona's
  components never modify the arrays the host returns, so nothing changes on screen.
  A package that an in-process worker's loader installs no longer writes git or npm output to the
  supervisor's terminal or waits on a credential prompt. Idle compaction stays unavailable: the host
  lifecycle check still fails on 1.6.0.
- Run limits (`maxChildren`, the token budget and `maxConcurrency`) now bound one tool run: one `council`,
  `/orchestrate` or mandated run, or one whole `flow` invocation. The phases of a flow share one child
  count, one token total and one concurrency limit; before, each phase had its own, so a wide flow could
  run far more at once than `maxConcurrency` and spend far more than the budget. A resumed flow starts a
  fresh budget. `/doctor` says what the limits bound. A flow that used to run in full may now stop with
  some legs reported as not run.
- A limit now stops only what has not started. A leg that cannot be admitted comes back as that leg's own
  failed result (`not run: the run's maxChildren limit (64) is spent` or `… token budget … is spent`, failure
  kind `limit`) and is never retried; legs already running finish and are kept. Each strategy returns the
  work already paid for: `fanout` lists the refused legs beside the finished ones, `pipeline` stops at the
  refused step with the previous output, `critic-loop` returns the last reviewed draft, `judge` and
  `compete` return the panel answers or diffs unjudged when the arbiter is refused, `synthesize` returns
  the gatherers' findings when the merge fails, `pair` says the navigator did not review, `map` plans its
  items from the children the run has left and reports the rest as not run, and `magi`, `debate` and
  `council-rounds` name a refused voter and never fall back to best-by-confidence over a panel a limit
  cut short: the votes cast must still reach the quorum (`council-rounds` also stops convening at that
  round). A flow keeps every failed phase's partial output in its report beside the failure.
- A unanimous ruling needs the `bestOf` quorum too: with `aggregate: "unanimity"`, one surviving vote on
  a panel whose other members failed is no longer reported as a unanimous winner.
- Exocom sends only ask, answer and targeted-offer frames over the wire. Claims, tasks, progress,
  releases and publications travel through the shared ledger, as before. A non-wake frame from a peer is
  dropped without a rejection, so its sender sees an ack timeout. On Linux and macOS Exocom's socket
  directory is prepared the same way as the broker's: a socket path longer than 103 bytes (a long
  `TMPDIR`) fails Exocom's start with `socket path too long` instead of binding a truncated path.

### Added

- `/doctor` probes git the way pi-persona runs it and reports `git: git version …` or
  `git: UNUSABLE (…)` with git's own first error line, so a git that cannot run for the Pi process
  (for example x86_64 Node under Rosetta on an Apple Silicon Mac) is visible before a worktree leg.

### Fixed

- A Mind review worker that reaches its 180-second deadline is now reported to the companion as failed,
  with the limit named, instead of as stopped. A stop looked like an interruption, so Mind retried the
  same review again and again; a user stop, an owner change and a session shutdown are still stopped.
- An in-process worker whose session cannot be created (rejected credentials, a loader error, an
  unavailable selected skill) now settles as a classified failure instead of throwing. A provider
  failure at that point is eligible for provider fallback, and the completion card and the repeated-
  failure guard see it. A progress consumer that throws can no longer fail a finished worker.
- A `council`, `/orchestrate`, mandated or `flow` run that reaches `maxChildren` or the token budget no
  longer fails the whole run and cancels its other legs, which discarded work already paid for. Legs
  already running finish and are kept; only legs that have not started are refused. The token budget is a
  threshold on usage already completed, not a spending cap: legs running when it is crossed still consume
  tokens.
- Reload, `/new`, resume and quit now stop everything before the session ends. They cancel timers,
  monitors and scripts, abort every run, and wait up to 12 seconds, once for everything, for workers to
  settle with their own result (stopped status, worktree recovery notice, archived result) before
  settling any that remain as "session ended" and closing the broker. A reload during a worker's session
  start used to leave the worker's environment markers set, so pi-persona and its companions came up
  inert, without personas or tools, in the next session; the markers are now released at the deadline at
  the latest. A worker session that finishes starting after its run was cancelled is now shut down and
  disposed, and a worker stopped while its session is still starting no longer holds a continuation slot
  until Pi exits. A reload can take up to 12 seconds when a worker does not stop.
- Worker transcripts that can never be resumed no longer fill the continuation quota. A new worker's
  admission first removes transcripts of stopped, timed-out, failed or aborted workers, leftovers of a
  crashed session, and expired conversations that retain no worktree. Saved unexpired conversations are
  still never removed to make room, and a transcript the session file still mentions is never touched. Stopped and timed-out in-process workers now run the bounded (up to
  5 seconds) shutdown that proves them quiescent, so their transcript is released at once, and a worker
  that settles after a reload frees its transcript too.
- A `monitor` exit job, `script`, output monitor or worktree `verification` command whose program exits
  while a background process still holds its output is reported when the program exits, with the line
  "a background process still holds its output; output after exit is not captured", instead of as a
  timeout at the deadline. Buffered output is read for up to 250 ms and the background process is left
  running. A verification in that state is an error and keeps the worktree without exporting it. The
  redirect workaround is no longer needed to see the exit.
- A failed Exocom send no longer removes the target's registry entry unless its process is gone. A
  transient connection error used to make the other sessions treat a live peer as having left and drop
  its claims and tasks. The entry of a peer that is alive but unreachable now stays until its process exits
  or its heartbeat goes stale (about two minutes), and sends to it fail as unreachable or as an ack timeout meanwhile.
- Program-event log cards no longer rescan the branch once per rendered card.
- The first creation of `persona/settings.json` works on filesystems without hard links (some network and
  removable volumes). It checks that the file is absent under the settings lock and renames atomically; a
  file that appeared first is still reported, and any other error still fails without overwriting.
- `PI_PERSONA_PEEK_MS`, `PI_PERSONA_CHECKIN_MS`, `PI_PERSONA_AGENT_MAX_MS` and
  `PI_PERSONA_AGENT_STARTUP_MS` accept only integers from 0 to 2147483647, as `/persona-settings` does.
  A value above that range, or a fraction below 1, used to reach the timer as about 1 ms, cancelling every
  worker at launch or polling continuously; 0 still turns the setting off. Anything that is not a plain
  integer, including `1e4` and `30000.5` (both accepted before), now falls back to the default.
- Definition files: a YAML block scalar (`key: |`, `key: >`) is refused with a warning instead of turning
  its continuation lines into top-level keys; an empty frontmatter block no longer swallows the body up to
  the next horizontal rule, and only a line of `---` (trailing spaces or tabs allowed) closes a block; an unknown `orchestration.mode` skips the persona with a warning instead of
  silently running it as `solo`; names and labels lose terminal control sequences, are folded to one line
  and are cut at 80 characters.
- `writeSet` and exocom `write_set` paths containing `*` or `?` are refused. They were compared as
  literal names and so looked disjoint from the files they matched.
- A majority vote for an option named `constructor` is no longer reported as a tie.
- A flow journal left with a partial last line by a crash no longer swallows the next entry, which made a
  completed phase run again; clearing a finished run's entries replaces the file atomically.
- `map` treats `maxItems` of 0, a negative number or NaN as the default cap instead of failing after the
  splitter has run.
- A headless `flow` that fails names the failed phase, the failure kind and a shortened error after the
  fenced output, even when another phase produced output.
- `code_outline` retries after a transient failure to start the parser or load a grammar instead of
  staying broken until Pi restarts; its failure text is indented like its call row.
- Contract failure messages are cut at 2,000 characters and each key in a path at 64, so a reply with
  an enormous key cannot produce an enormous error. A top-level field whose name is not an identifier is
  shown as `"risk-level"` rather than `["risk-level"]`.
- F9 worker chat: a tool the worker named but never started is closed when the run settles instead of
  showing as running forever; pressing up while everything fits no longer stops the view following new
  output; the legend shows the live key bindings.
- A worktree leg that fails before its worker starts is no longer described as possibly still writing,
  and a failed worker's recovery notice no longer says its verification was skipped.
- Steering a child-process worker that has already disconnected reports the steer as not delivered
  instead of accepting and dropping it. Steers sent before a worker connects are buffered up to 16.
- Exocom: two sessions reclaiming the same lock left by a crashed one can no longer both hold it, because
  only one reclaims at a time and it rechecks the lock first; on Windows and macOS two claims that differ only in letter case conflict; a spilled
  message the receiver rejects no longer leaves its copy on disk.
- Upgrading a seeded default counts as migrated even when its backup cannot be deleted, and the leftover
  backup is reported on its own.
- A throwing telemetry heartbeat no longer becomes an uncaught exception.
- `requireDisjointWrites` now holds across calls. Interactive `delegate` runs in the background, so a
  writer requested in a later call ran beside the writers still live without any ownership check. It
  must now declare a valid `writeSet` disjoint from theirs, and it cannot start beside a running writer
  that declared none (a tracked `council`/`flow` run counts as one). Absolute or escaping `writeSet`
  paths are refused for every writer under the policy. Readers are never blocked.
- Definition loading no longer drops files silently or aborts: a malformed preset, an unreadable
  definitions folder or `teams.yaml`, and a persona `council.preset` naming no installed preset are
  reported in the startup notice and `/doctor`. A malformed `teams.yaml` used to throw out of session
  start, skipping session-identity restore and persona activation; it is now skipped with a warning and
  the other team layers still load.
- Worktree isolation no longer reports only "requires a Git repository" when git itself fails: the
  message now carries git's first error line or exit code, as the Git status check already did.

## [1.19.0](https://github.com/AeonDave/pi-persona/releases/tag/v1.19.0) - 2026-11-18

### Added

- F9 worker chats with expandable tool arguments/results and reasoning, search, anchored scrolling
  and a recent-workers group using existing async retention. Both engines share the bounded chat
  projection; viewing creates no model request or additional transcript archive.
- `/agents send <name|run-id> <message>` with live worker autocomplete and explicit ambiguity
  handling, reusing F9 steering without automatically starting or resuming workers.
- Nested output contracts with objects, arrays, integer fields and bounded validation. The bundled
  `findings` contract carries file, line, severity and evidence without replacing `finding`.
- Optional worktree verification commands before artifact export, with runtime-observed evidence,
  permission rechecks, bounded output and retained recovery work on failure.

### Changed

- Every pi-persona window uses one frame: F9, the model picker and `/persona-settings` share its
  border, a margin above and below the content, an accent title, rules between title, content and
  keys, and one key legend (`↑↓ move · ⏎ select · esc keep default`) with labels taken from your
  keybindings, wrapped between entries. Input rows are titled fields (`Steer <worker>`, `Search`,
  `Filter`). The companion's F10 inspector receives the margins through the shared frame. The model
  picker opens as the same 90%-wide overlay from council setup and from the settings Models action
  (it used to replace the editor there), and its list uses the rows the window has instead of a
  fixed twelve. The settings page stays in the editor slot, centred at the same width, and leaves
  room for Pi's footer. Short terminals drop decoration before content, so the selected row stays
  visible.
- The MAGI cores' roles are named in English (Driver, Regulator, Synthesizer) like the rest of the
  interface. Existing installs receive the renamed defaults unless the files were edited.
- A finished `script` or a terminal `monitor` event shows one transcript card instead of two: the
  wake the model received, titled like a timer card (`script exited · build`,
  `monitor event · watch ended · status`) and coloured by outcome. Expanding it also shows the
  run's complete retained log. The saved log entry draws only when no wake for it is queued or on
  the current branch (a cancellation, a start failure, a wake discarded before delivery), in the
  same grammar (`monitor cancelled · deploy`). Compaction keeps or drops the card together with the
  model text.
- A worker's reasoning effort follows its model in one format everywhere a model is shown: launch
  cards, the live tree and widget, F9 rows and headers, council/flow launch rows, run-failure cards
  and Exocom peer rows. Levels are always written in full (`haiku-5 · medium`, `xhigh→high` when
  Pi reports a different level);
  the one-letter tree siglas are gone, a known `off` is shown and an unknown effort is omitted.
  Exocom peers self-report their effort through an optional, validated registry field.
- Council and flow launch cards list one short `<member> · <model> · <effort>` row per participant,
  like delegate cards. A model the operator has yet to pick reads `model pending`; the current
  default and the full model references stay in the expanded card.
- While the model is still writing a tool call, every pi-persona tool card shows one line, the tool
  name and Pi's spinner (`delegate ⠋ preparing…`), instead of flashing placeholder cards such as
  `delegate ?`; the full card appears once the arguments are complete.
- Render the `agent_name` card like `exocom_name` and the other tool cards: a lowercase title and
  the shared literal result renderer instead of a one-off accent-coloured receipt.
- `code_outline` shows matching counts, declarations, containers and line ranges in an expandable
  card. Technical provenance stays in expanded details; model-facing output is unchanged.
- `show_image` displays a centered image without a success card or metadata rows; click and
  keyboard expansion still enlarge it. Pixel averaging preserves fine features when reducing
  images, and plain ASCII follows the theme's light or dark background.
- `delegate` advertises one canonical nested argument shape. Pi's preparation hook decodes
  supported string-wrapped inputs before validation, reducing schema duplication while preserving
  ownership, tool grants, briefs and launch gates.
- Active delegation guidance separates single, batch and continuation calls and makes tool-grant
  ownership rules visible before model-selection advice.
- The README shows the interface at work: five recordings of the real TUI with scripted model
  replies (`scripts/demo`), a table of every council strategy and which persona defaults to it, and
  a workflow diagram redrawn in the banner's palette from `assets/workflow.svg`.

### Fixed

- Show the resolved effort on running delegate and council/flow rows in the live tree. A delegate
  leg without an explicit `thinking` (agent or child default) and a council member without a
  declared one previously showed no effort until it settled, although the launch card showed it.
- Draw the separator rows F9 already reserved. Blank rows were dropped by the host text component
  while the row budget and pointer mapping still counted them, which crowded the panel and put list
  clicks one row off.
- Refresh the Exocom widget and status line as soon as a send is delivered. The per-peer `sent`
  and aggregate `out` counters previously stayed stale until the next 30-second heartbeat, while
  received counts updated immediately.
- Bound compact tool results and F9 tool/reasoning previews by visible terminal rows, including
  narrow widths and wide characters. Long output no longer pushes a collapsed tool's status out
  of view; expansion preserves the full retained text.
- Release conversation leases when admission, policy or fingerprint checks fail before a worker
  takes ownership, avoiding stale busy locks and blocked continuation.
- Retire F9 reader state when a worker attempt resets, and release orphaned chat caches on exit,
  tree reset and panel disposal.
- Reject invalid programmatic output contracts before launching either engine; a complete JSON
  reply cannot bypass its root contract by supplying a valid object nested inside it.
- Keep runtime verification summaries compact and preserve observed command evidence when a
  later worktree check fails, including across bounded terminal-result reads.
- Bound every JSON-recovery scan attempt, including unmatched delimiters, so malformed worker
  output cannot trigger quadratic rescanning of the whole reply.

## [1.18.1](https://github.com/AeonDave/pi-persona/releases/tag/v1.18.1) - 2026-11-18

### Added

- `/exocom status` and `/exocom help` clarify status and usage, and inactive status identifies
  activation, persona permission and startup failures when known.
- Completed delegates can continue their saved worker conversation by latest run ID. Intercom
  lists conversation availability and explicitly forgets a conversation and its retained worktree.
- After Pi compacts the supervisor context, the next request receives a bounded, current snapshot
  of pending runs and asks without a separate wake or history entry.
- Delegate, council and strategy workers can receive selected skill instructions directly in Pi's
  native skills section; missing or model-disabled selections fail before provider use.
- `show_image` displays bounded local PNG/JPEG/GIF/WebP previews with Pi terminal graphics when
  available and ANSI/ASCII cell fallbacks. Image pixels are kept out of model-facing tool results;
  use `read` for visual analysis.

### Changed

- The README presents the main workflows and features first, linking technical contracts and
  limits to the canonical documentation.
- F9 and Mind's F10 share one responsive window frame. F9 respects allocated height and narrow
  widths, repaints after height-only resize, supports page navigation and uses native steering
  input for paste, Unicode and cursor editing.
- One `persona-background` status replaces the bare-number `persona-agents` status: `kind=count`
  pairs in the order `agents monitors timers scripts`, zero counts omitted, cleared when nothing is
  in the background, so a companion frame can show that monitors, timers and scripts will report
  back too. The `persona-agents` widget is unchanged. Compatibility: a frame that read the removed
  `persona-agents` status (pi-theme-1337 0.4.2 and earlier) no longer shows a live agent count;
  current pi-theme-1337 reads `persona-background` for its end-of-run summary and terminal title
  instead, alongside `persona` and `persona-cost`.
- Tool receipts say only what the call line above them does not: `armed · exit · deadline in 9m 59s`
  under `monitor arm CI run finished`, `armed · fires in 14m 59s`, `started · deadline in 9m 59s`,
  `launched run-5` for `council` and `flow` (the resolved strategy, roster or flow name stays when
  the call omitted or differed from it), `launched run-1, run-2` for `delegate`, and `failed`,
  `complete` or `stopped · checkpoint <id>` headings without the tool name. Model-facing results are
  unchanged.
- Card titles name the event and carry its counts once — `settled · 1 done, 1 failed`,
  `check-in · 2 running, 1 done`, `stalled · 1 running`, `timer fired · status review`,
  `monitor exited · <label>`, `monitor event · watch ended · <label>`, `4 monitor events`,
  `session restored`, `intercom question`, `exocom answer` — instead of `intercom update · <state>` /
  `update · info`. A busy-session backlog leads a collapsed event card as `5 older events omitted`.
  The host's expand hint sits on the title row (`(ctrl+o to expand)`) whenever the whole title fits
  beside it, and otherwise takes the last row, so a title's counts are never clipped to seat it.
  Names and counts come only from runtime-owned lines: a watched process's fenced output cannot add
  a monitor or script event, and a wake message cannot rename its alarm.
- Check-in titles count queued runs apart from running ones also when the digest omitted runs
  (`2 running, 1 queued, 64 settled`).
- Compact status rows count `1 turn` / `2 turns` and show usage as `216k tok`, like the agent
  widget; the expanded digest keeps its cumulative-usage wording. Every clip in a card ends in `…`.
- The agent widget paints with the active theme's tokens, read at every render so a theme switch
  repaints it: names `text`, detail and clocks `muted`, tree connectors, separators and the
  `… +N more` hint `dim`, status glyphs in their state tokens, and stall, wait and failure flags in
  `warning`/`error`. A clipped row shortens its detail first and keeps those flags whole, spaced
  from the ellipsis.
- The agent and Exocom widgets inset their rows one column, as Pi does for string widgets, and
  append no blank row: the gap toward the editor belongs to the editor and the theme.
- An expanded Timers, Monitors or Scripts heading whose rows all fall below the widget's fold
  folds into the wake digest instead of spending a row on a restated count; a collapsed heading
  keeps its row as a control. `… +N more` counts every tree row not drawn, folded headings
  included. An expanded `delegate · N legs` heading keeps one leg under it (a failed, stalled or
  waiting one first) whenever that still fits beside every digest, instead of showing an open
  heading with nothing under it.
- Hidden stalled workers get their own digest row (`⚠ 2 stalled: <first leg>`) instead of being
  counted as active workers.
- The F9 overlay and the model picker draw their frame lines with the `border` token, like Pi's
  own dialogs; titles and the selected row keep `accent`.
- The Exocom widget's own row no longer repeats this session's model and context percentage, which
  Pi's footer already shows live (`📡 Nova · planner · workspace repo [ab12]`). Peer rows keep
  theirs, and what the session publishes to the registry is unchanged.

### Fixed

- `show_image` no longer leaves a blank preview in Herdr over Windows Terminal. Auto mode uses
  terminal cells inside Herdr unless `PI_IMAGE_PROTOCOL=kitty` or `iterm2` explicitly selects a
  known-compatible graphics path; native previews outside Herdr keep Pi's capability detection.
- Rapid persona switches now apply in order with their remembered choice and Exocom state.
  Queued selections use the current definitions after reload, and shutdown invalidates pending
  selections and late controller commits.
- Provider fallback retains usage from every executed attempt while preserving the final
  attempt's outcome and context snapshot. A failing notification cannot interrupt recovery.
- Child-process progress consumers cannot crash stream handling or leave a completed worker
  pending; final result delivery and temporary prompt cleanup remain independent of observers.
- Startup authentication completing during shutdown no longer restarts Persona telemetry after
  its teardown, including while another extension is still cleaning up.
- Accepted Exocom postcards pending at `/reload` survive a bounded, one-use handoff to the same
  session and scope, preserving reply routing and hop limits. Startup and teardown gate admission
  and delivery; duplicates remain acknowledged when the inbox is full or their pending receipt
  outlives the seen-ID cache. Ineligible handoffs warn instead of promising crash recovery.
- `/exocom` rejects unsupported arguments instead of silently displaying status, and retains
  startup failure diagnostics. The live collaboration smoke can load an explicit provider extension
  before resolving its model in an isolated profile.
- Preserve an isolated worktree when its bounded diff export fails or execution throws before
  export, with its path and starting commit available for recovery. Keep worker diagnostics and
  usage, stop automatic retries over retained work, and carry recovery notes through `compete`
  even when another candidate wins. Successful exports retain their normal cleanup, except for a
  resumable delegate's worktree, which stays available for its next turn.

- `code_outline` now reports JavaScript function-expression bindings and class arrow fields, callable C/C++ declarators (excluding function-pointer data), C++ destructors and fully qualified out-of-line methods, Rust trait methods, and members under C# file-scoped namespaces. Separate declaration and definition nodes remain separate syntax rows.
- Folded delegate failures and pending asks keep their `N failed` / `N waiting` alerts visible
  at 30- and 40-column widget widths by shortening the descriptive label first.
- Cost reconstruction uses the terminal archive's canonical record parser: malformed records
  cannot invent spend or reserve the reference of a later valid record.
- Pending costs that round to zero clear their status instead of leaving a `$0.000` ghost
  after fully billed runs settle in a different summation order.
- A flow checkpoint whose phase id imitated the queued or stall wording no longer made its run read
  `queued` or stalled on a check-in card: both are recognized only as the whole runtime suffix of the
  run's line.
- `persona-cost` (child spend not yet on a tool result) survives a restart, `/resume` or fork: every
  session start rebuilds it from the session's terminal-result records and billing tool results,
  never counting spend already in Pi's footer twice. Each record counts once per record (two runs
  that shared a run id in older files are two runs); a billing claims the record its receipt names,
  or the most recent earlier record with its run id; a billing whose run left no record changes
  nothing. Only the sums are restored, so history can never stop a new run's usage from reaching
  its collecting tool result. `/orchestrate`, `/flow` and mandated `orchestration:` turns now record
  their root with a `root:<uuid>` run id so their spend survives too (older sessions stay
  under-counted). A run settling after a session change no longer lands in the next session's
  figure. Still lost on restart: spend of runs whose record was never saved, of an untracked root
  or a tracked `council`/`flow` whose strategy threw (its record holds no leg usage), and failed
  model-recovery attempts (full list in `docs/ARCHITECTURE.md#companion-status-keys`).
- Run ids no longer repeat within a session file after a fork or a crash for any run the file
  names: every session start continues the id counter past the highest run id in terminal records,
  `pi-persona:runs` entries, and `delegate`/`council`/`flow` launch receipts, `delegate` settles
  and successful `intercom result`s, whatever session id wrote them — so a background run still in
  flight at a crash, or whose record was dropped, keeps its id. A run nothing in the file names (a
  headless call still in flight at the crash, or a headless `council`/`flow` or Mind worker run
  whose record was not saved) can still be reissued.

## [1.18.0](https://github.com/AeonDave/pi-persona/releases/tag/v1.18.0) - 2026-11-13

### Added

- `reverser` and `multiagent` supervisor personas: skill/appskill-led artifact analysis and
  general-purpose task coordination, respectively, without hardcoded skill or tool inventories.
- Grouped Timers, Monitors and Scripts in the live widget and F9, with shared fold state,
  mouse support in alternate-screen mode and keyboard controls. F9 includes read-only Exocom peers.
- Asynchronous `script` execution for literal executable arguments or inline Pi shell commands,
  with process-tree stop, bounded session-owned output, completion wakes and restart-loss notices.
- Default supervisors and workers expose Pi's native `grep`, `find`, and `ls`; Windows also exposes native PowerShell. Existing host implementations and tool clamps remain authoritative. Pi may download `rg`/`fd` on first use when missing.
- Added one lazy MIT WASM AST backend for bounded `code_outline` reads across JavaScript/JSX, TypeScript/TSX, Python, Go, Rust, C-family and C# source. C-family uses the C++ grammar (not strict-C/compiler validation); unsupported extensions and syntax errors fail clearly. Only bundled read-only scout/reviewer/architect allowlists were updated; explicit user grants remain narrow.

### Changed

- Bundled personas now express specialized methods rather than autonomous authorization policies
  or tool vetoes. Planner, Researcher and Audit can follow through on requested implementation;
  supplied user/project/platform constraints and runtime permission enforcement remain authoritative.
  Elite requires actual domain-skill loading while retaining its technical player-coach standing.
- Worker model and effort selection is task-fit within the selected provider. Aggregator guidance
  defaults to a small useful set of workers on the supervisor's exact model, not a catalog sweep.
- Target Pi 1.5.2, with the four development SDK packages updated together. Host packages
  remain wildcard peers supplied by Pi. Removed the obsolete development-only `undici` override:
  the current host already pins the patched version. Idle compaction remains qualification-blocked.
- Supervisor and normal worker prompts carry stable evidence guidance: preserve the check's actual
  exit status, distinguish observed commands/APIs from inference, and compare expected and actual
  digests before claiming a verified hash. This applies independently of optional spines and saved definitions.
- Non-worktree change reports identify a Git status snapshot delta, not worker authorship. Scope
  warnings remain advisory observations; unchanged status codes are not proof of unchanged contents.

### Fixed

- Custom messages and history cards share primary-click expansion through the common frame,
  including companion consumers. Local expansion survives ordinary renderer rebuilds; global
  expansion changes remain authoritative and native tool shells retain their own click handling.
- F9 closes the agent panel from list, group, detail and steering views without submitting drafts
  or stopping workers. Global `X` stop-all includes workers inside collapsed groups; presentation
  folding no longer changes the runtime cancellation set.
- Explicit live result collection returns pending non-blocking Intercom notes without duplicating
  the completion wake. Notes remain separately bounded and retrievable without changing result
  pagination; active asks and messages outside the delivered snapshot remain unread.
- `code_outline` rejects excessive structural/traversal/metadata work explicitly, before deep
  nesting can amplify intermediate allocations. Query and row limits do not bypass those budgets.
- Delegate launch receipts show inherited effort as well as explicit selections, retain it in
  history, and reserve its space when long names require compacting the row.
- Intercom send cards use the recipient's assigned name, with the exact bus handle and sent
  message in expandable details; the identity snapshot survives worker disposal and history replay.
- Delegate batch headings share click and keyboard folding with timer,
  monitor and script groups in the live widget and F9, retaining hidden-worker attention counts.
- Parallel delegate refusals for missing write ownership retain the submitted arguments and the
  admission assessment in expandable details, so misplaced fields and inherited writer tools can
  be diagnosed without enlarging the collapsed card or the model-facing error.
- Periodic Intercom wakes now share the completion delivery's bounded snapshot and consume notes
  only after a successful host send. Failed sends preserve unread messages for retry; clipped
  deliveries retain message IDs for explicit retrieval.
- Completion previews use persisted runtime states and aliases instead of parsing worker prose.
  Multiline errors and clipped reports can no longer manufacture extra failed-run rows; older
  history without a snapshot remains readable through a literal expandable preview.
- Windows drive-relative ownership paths such as `C:foo` are rejected along with absolute and
  escaping paths. Drive-root normalization preserves its distinction from drive-relative syntax.
- Child-engine setup and spawn share one cleanup path, including partial broker registration,
  steering setup failures and reader revocation errors.
- Monitor/script observers cannot interrupt admission, cancellation or event delivery when an
  archive or UI callback throws. Both adapters use the same observer isolation rule.
- Native tool activation preserves partial builtin selections, including an SDK session starting
  with `noTools: "builtin"` and `tools: ["+read"]`; automatic additions require the full native base set.
- In-process workers skip automatic native-tool additions when the root CLI selects tools explicitly;
  each worker's explicit grants and exclusions remain independent.
- Mind worker and local-activity labels use lowercase `mind` in the live tree and summaries.
- Unified Intercom/Exocom message previews, completion, checkpoint, stall and recovery cards with
  lowercase headings and assigned worker names. Expanded cards retain complete routing, model and
  trust diagnostics; sender aliases survive worker disposal and child-process broker delivery.
- A worker finishing before the periodic inbox check now delivers its last unread progress in the
  existing completion wake. Failed delivery leaves it queued; active asks keep their reply path.
- Delegate, council and flow launch cards expose the submitted prompt through native expansion,
  including click support and the configured key hint. Parallel ownership rejections give compact
  remedies and ignore tasks that the child limit would never launch, while preserving verifier guards.
- Synchronous background-process startup failures retain their error cause instead of appearing cancelled.
- Restart-loss notices distinguish pending notifications from processes that were still active.
- Native tool activation preserves SDK sessions with disabled builtins, including custom tool overrides.
- Intentionally empty compact previews render small title-only informational notes, with expansion
  available for full detail, rather than inserting a misleading `(no output)` body.
- Standalone entry cards, including checkpoints, stall warnings and progress recovery, honor the
  current native output padding just like completion messages. Persona and loaded Mind share one
  composable card frame through a versioned local presentation query; native tool shells stay Pi-owned.
- Tool and custom-message expansion hints use the host-provided keybinding context, so installed
  extensions display the operator's configured keys rather than another SDK copy's defaults.
- Invalid archive paging requests distinguish out-of-range offsets, offsets inside a surrogate
  pair, and invalid limits. Diagnostics report the stored body's actual bounds and recovery steps.
- Stopped and failed runs retain a longer partial output when it is an exact-prefix extension of
  the terminal output, consistently in archive capture and explicit live retrieval. Successful
  final outputs still take precedence; unrelated partial transcripts do not displace a terminal answer.

### Tests

- Prepare real native search binaries before offline SDK integration tests and isolate both Persona
  and SDK agent-directory overrides. POSIX FIFO fixtures use the current SDK execution context and
  structured exit status without skipping the real FIFO check.
- Installed-package qualification installs only the candidate's declared runtime dependencies in
  its temporary package directory, checks that Pi peers still resolve to the host, and executes
  JavaScript and TypeScript outlines from the tarball on both engines without runtime network traffic.
- Characterized archived Unicode pagination at the default, maximum and minimum page limits,
  including surrogate-pair boundaries and lossless reconstruction using the returned `nextOffset`.

## [1.17.6](https://github.com/AeonDave/pi-persona/releases/tag/v1.17.6) - 2026-10-27

### Added

- Restored the idle-compaction implementation behind a host qualification block. Context settings
  disclose that it is unavailable; saved or environment opt-ins cannot start it. Defaults remain
  off, 15 idle minutes and context above 40%, with one attempt per idle episode once qualified.
  An offline host regression check tracks the Pi lifecycle defect separately from the green suite.
- `data` persona for data engineering, science, and analysis, with explicit grain and
  metric definitions, reproducible evidence, independent cross-checks, and stated uncertainty.
- F9 group overviews compare worker states, model/effort, activity and bounded results, with
  identity-preserving drill-in/back navigation and controls limited to the selected worker.
- Overflowing agent summaries retain hidden active work and pending supervisor asks. Worker
  details show known cumulative usage separately from current activity; settled fan-out previews
  remain inspectable until the batch finishes without retaining live control handles.

### Fixed

- Final worker output now joins every text block in order, excluding reasoning and tool content,
  so a JSON response split across text blocks is not truncated.
- Mind workers may make one format-correction request after bounded malformed JSON, within the
  same tracked run, original model/effort, concurrency slot and deadline. Usage includes both
  attempts and survives exceptions after reported progress; parent memory validation still applies.
- Routine async status cards are off by default; live rows and F9 retain ongoing progress.
  Stall warnings show the observed quiet duration, and a genuine progress resume is reported once
  per episode. Long names cannot crowd the warning or waiting reason out of narrow cards.
  Episode cards replace coincident opt-in routine updates instead of duplicating them.
- The missing-judge regression test now checks `params.judge` literally, removing the ineffective
  regular-expression escape flagged by CodeQL #15.
- Intercom archive reads show their result reference in the call card and label the bounded text
  range in UTF-16 units rather than presenting text offsets as page numbers.
- Intercom distinguishes unknown bus handles from full inboxes, explains the exact addresses used
  by send, steer and reply, and no longer claims that coaching off makes every child's bus unavailable.

## [1.17.5](https://github.com/AeonDave/pi-persona/releases/tag/v1.17.5) - 2026-10-25

### Added

- A visible asynchronous Mind maintenance worker, pinned to the current session model and effort.
  It shares normal concurrency, F9 controls and result archival, has no tools or model fallback,
  and returns its completion to Mind without starting another supervisor turn.
- Loaded-companion presence, live memory ownership and bounded `Mind` activity rows. Mind can
  require the actual loaded Persona partner and follow persona changes even with persistence off;
  both engines freeze that owner for delegated legs. Activity stays separate from agents, controls,
  wakes and model usage. These paired contracts require the updated Mind and Persona together.

### Fixed

- Council, MAGI, auxiliary actors and flow legs keep their own model and effort in the live
  tree and F9 when abbreviated roles collide or identical roles use different inline pins.
  Runtime callbacks carry exact attempt identity; retries clear stale observations and terminal
  rows use the engine's observed model. Saved model assignments remain keyed by the full role.
- Terminal-result capture survives reactivation of the same extension and tracker. Shutdown
  revokes the old archive owner without removing the capture observers or changing their order
  before completion notifications; late results cannot enter another session's archive.
- Child broker contacts confirm one-way delivery only after admission to the host bus.
  Full inboxes, disconnects, cancellation and missing receipts no longer report `delivered: true`.
  Receipts are bounded and never count as a supervisor answer or authorization.
  Unconfirmed sends and errors after admission no longer claim that the message was dropped;
  the supervisor may already have received it.
- Reference-flow diagnostics fence worker excerpts even on the defensive missing-reference path.
- A worker-provided patch remains usable after worktree capture fails, with an explicit warning
  that the patch was not verified against the final worktree state.

## [1.17.4](https://github.com/AeonDave/pi-persona/releases/tag/v1.17.4) - 2026-10-25

### Added

- Voluntary Exocom collaboration: generation-bound shared tasks with atomic pickup/write claims,
  expiring optional invitations, bounded attributed evidence publication and self-reported profiles.
  Stale ownership remains visible without automatic takeover; task/evidence reads are paginated.
  See [the collaboration guide](docs/COLLABORATION.md) for the authority and retention contracts.
- Uniform operator views across every pi-persona surface: tool cards and commands use compact
  purpose lines with shared-literal expansion (monitor, timer, models, read_result, agent_name,
  contact_supervisor, contact_peer); session cards share the delegate-family frame (`Event · datum`
  titles, indented clipped lines, boilerplate-free compact with drift-guarded projections, full
  payload on expansion); the agent tree and F9 overlay show each leg's effort sigla (`mn l m h xh mx`,
  off renders nothing) with honest requested→observed divergence, and delegate launch cards show the
  full effort level next to the model.
- Audited all operator notifications: bounded and sanitized toasts, single-surface settlement
  announcements (done/stopped announce once via the follow-up card; failures keep their immediate
  durable surface).
- Installed-tarball qualification harness (`scripts/qualify-package.mjs`): packs and inspects the
  artifact, installs it into isolated temporary hosts, and exercises real delegation, stop and
  shutdown on both engines with a faux provider, network tripwires and empty credential stores.
  Current policy: latest stable Pi only (1.4.0); historical host versions are rejected.
- Per-leg thinking/effort: a typed `thinking` level on agents, delegate single/batch calls, roster
  and council members, and auxiliary actors. Precedence is explicit leg/member > agent definition >
  the existing configured/inherited child setting; malformed values fail before launch. Both engines
  report requested and observed Pi effort separately (an observation is Pi's requested effort, never
  a claim about provider cognition); the child engine passes a separate `--thinking` argument and the
  model-suffix synthesis is gone.
- Bounded durable terminal results: settled delegate/council/flow outcomes are saved as versioned
  session entries with immutable `result:<UUID>` references (count/byte budgets, honest truncation
  and storage receipts). `intercom results` lists them and `intercom result { ref, offset, limit }`
  reads pages after reload — read-only: no respawn, no rebilling, no extra wake. The restore notice
  now distinguishes vanished runtime work from retained terminal reports.

### Fixed

- Show every council/flow participant's launch model and requested effort, including auxiliary
  judges and repeated roles with distinct inline selections. Persist the receipt for history;
  pending model setup remains explicit. Role hints omit code and technical identifiers rather than
  turning environment-variable names or Git refs into reviewer labels.
- Treat failed model-availability reads as unavailable rather than advertising the whole catalog.
  Session identity failures remain explicit and cannot reuse a previous owner or synthesize a
  process-based identity; branch recovery restores the persisted name.
- Admit granted bridge communication tools through Pi 1.4's plain tool allowlist, so a read-only
  worker can still contact its supervisor. Empty grants, explicit exclusions and semantic bus denial
  remain restrictive; sibling contact requires peer opt-in.
- Refuse incompatible reference-flow journal versions and non-successful archived phases without
  respawning completed work, including unapproved saved checkpoints. Retain truncation provenance
  in resumed previews and final reports.
- Label compact status usage as cumulative input/output tokens, distinct from context occupancy.
- Preserve observed model identity after recovery in terminal results and completion views, while
  launch cards retain the original selection. Requested and observed values remain distinguishable.
- Announce a successful or stopped async run ONCE: the completion follow-up card is the single
  settlement surface (the tree row already settles immediately); the duplicate info toast is gone.
  Failures keep their immediate durable card/sanitized toast.
- Pin isolated worktree exports to the starting commit, preserving worker commits together with later
  uncommitted changes and new files in the returned patch.
- Keep unanswered supervisor decisions/interviews unresolved instead of suggesting implicit approval.
  Expose explicit outcomes and suppress bus activity for already-cancelled calls.

### Removed

- Remove the `/persona none` alias; use `/persona off` to deactivate the current persona.
- Remove obsolete host API facades, the CJS-only Pi resolver fallback, unused session/notifier
  options, unemitted identity-message aliases and redundant internal re-exports. Callers and test
  fixtures now use the current Pi contracts directly.

### Changed

- Clarify and regression-test `/persona restore`: overwrite all bundled defaults without pruning
  additional custom personas, agents or resources. Settings, credentials and sessions are not reset.
- Target the latest stable Pi only (currently 1.4.0): development pins, `MIN_PI_VERSION`, docs and
  the package-qualification gate move together, and historical host versions are rejected. A scoped
  development override pins `undici` past known advisories inside the Pi 1.4.0 host dependency tree.
- Align source SDK smoke checks with the canonical settings store and the current interactive vs
  headless execution contract; settings qualification also rejects historical host versions.

## [1.17.3](https://github.com/AeonDave/pi-persona/tree/v1.17.3) - 2026-10-23

### Added

- Show bounded, sanitized live stdout/stderr tails for monitors without adding semantic events or
  model wakes. Recover terminal captures with `monitor result`, including after reload, from the
  owning session JSONL rather than sidecar files. Session-wide visibility includes sibling branches;
  record/byte budgets remain global across navigation and reload. Document secret retention and copies.

### Changed

- Use native Input and fuzzy search in model pickers, preserve exact qualified references and current
  selection, and show useful model metadata. Keep catalog eligibility and provider routing unchanged.
- Consolidate plugin-owned session cards, bounded literal tool previews and width-aware widgets.
  Expanded prose uses native Markdown; logs and operational diagnostics remain literal. Reuse active
  theme colors and host-owned tool shells. Settings hints follow configured keybindings.
- Display active and completed agent usage through the same directional input/output/cache/cost
  formatter, using copied existing counters without changing accounting or budgets.

- Show the current model first in `models`, followed by nearby candidates from its provider, textual
  name root and numbered generation, ordered by cost band then numeric version. Preserve distinct
  worker variants without filling the list with cheap legacy models. Explicit queries still search the full eligible catalog.
  Numeric host prices determine relative `cost:low`/`cost:medium`/`cost:high` bands per provider;
  missing/zero prices stay unknown. Context and reasoning support accompany them without equating
  price with capability, speed or effort. No model-name-to-tier table is used.
- Make supervised delegation the normal choice for bounded independent work, while keeping quick,
  trivial or tightly coupled work available to the supervisor. The supervisor owns decisions and
  reviews results; model selection favors suitable recent candidates without forcing an explicit
  alternative when only the current model is known to work.
- Rewrite the Dev, Elite and Swarm prompts in `c475341` around task-fit delegation and direct-work
  exceptions. Migrate recognized pristine v1.17.2 copies to the new defaults while preserving
  user-edited copies. Swarm now documents that one worker model serves the whole `map` batch.
- Cache current-provider model candidates for the supervisor. Acquire them once, refresh when the
  base provider/model changes or the catalog is explicitly queried/refreshed, and reuse them across ordinary turns.
  Explicit user choices can still select another configured provider; the LLM chooses worker task fit.
- Give delegate launches a compact alias-led header with agent/model metadata and a brief receipt.
  Persist async TUI failures as expandable cards: concise cause first, full technical diagnostic on
  expansion, with the existing single supervisor completion wake. Use the active theme's semantic colors.

### Fixed

- Describe omitted model selection truthfully: saved and agent-configured choices remain in force.
  Selecting the supervisor deliberately requires its exact qualified reference and authorization.
- Respect staged shared model assignments while preserving direct and inline overrides.
- Read tool failures from the native host render context; preserve literal host diagnostics and retain
  Markdown for real reports with failed legs. Bound Exocom previews and show expansion hints only when needed.
- Neutralize bidi and Unicode separators in recovered monitor logs and both archive-card views without
  rewriting raw captures. Coalesce full monitor projection into the existing UI frame instead of rebuilding
  it per chunk; terminal events, cancellation and teardown preserve the last tail and clear pending work.
- Qualify the settings SDK smoke against the intended narrow-picker truncation contract while requiring
  complete qualified references at wider widths and cancellation without writes.
- Share capped gateway shortlists across model roots, starting with the active model's root, instead
  of letting alphabetically early vendors fill the list. Recognize snapshot dates inside model IDs,
  including Bedrock adapter suffixes, without treating those dates as release versions.
- Invalidate cached candidates after explicit model refresh, including partially successful refreshes.
  Apply the same `models` capability gate to the standing brief and delegation reminders.
- Retry unsaved automatic model choices after a stopped picker. Serialize `/orchestrate` and `/flow`
  setup with checkpoint dialogs, and allow stopping a command while its setup is still queued.
- Respect the host's per-model availability filters instead of restoring every model of an active or
  registered provider. Curated native-extension catalogs and the exact current model remain discoverable.
  Delegation reminders use the same eligible catalog and preserve the current model within their cap.
  Provider authentication is no longer presented as a guarantee of account access to every model.

## [1.17.2](https://github.com/AeonDave/pi-persona/tree/v1.17.2) - 2026-10-22

### Added

- Let an agent declare the area it alone writes with `writeSet` in its frontmatter (`research` declares
  `[.research/]`): a write-capable `delegate` leg that names no `writeSet` inherits it, so a persona with
  `requireDisjointWrites` no longer refuses a read-in-intent agent as an unknown writer and the supervisor
  does not have to strip its tools. A leg's own `writeSet` still wins, and the field stays declarative.
  The disjoint-ownership refusal now names each missing leg with the parameter to add (`writeSet`, or
  `tools: ["read","grep","find","ls"]`) and the `concurrency: 1` alternative.
- Show armed timers and active monitors as rows in the sticky agent widget and the F9 / `/agents` panel,
  beside sub-agents: `◉ <label>  <id> · <mode> · <elapsed> · deadline in <remaining>` (an `output`
  monitor reads `k/N events` as they arrive) and `⏰ <label>  <id> · fires in <remaining>` (just
  `⏰ <id>  fires in <remaining>` when the timer has no label). A countdown
  replaces the stall clock, so a quiet watch is never flagged `⚠ stalled`. `⏎` opens the command, cwd,
  times and last 40 event lines (monitor) or the fire time and message (timer); `x` cancels that one
  watch or alarm like `monitor cancel` / `timer cancel`. They are rows, not agents: `X` stop-all, the
  `N agents` status and telemetry never count them, and they are not restored after a restart.
- Run `council` and `flow` as ONE tracked background run in interactive sessions (TUI and RPC), like
  `delegate`: the call returns a receipt, ONE completion follow-up carries the ruling or outcome, and
  `intercom result`, `peek`, `stop`, `stop { to: "all" }` and f9 reach it through the same `async:<runId>`
  root. Headless `pi -p` launches the same run and joins it inline. A run holds one `maxConcurrency` slot
  (shown `queued` until granted); the strategy SDK's own semaphore still gates its legs. A flow parked at
  a checkpoint reads `waiting for operator at checkpoint <id>`, is skipped by the stall watchdog, and never
  wakes the model.
- Stop a `/flow`, `/orchestrate` or mandated `orchestration:` run as a whole: each registers its own abort
  under its root row, so shutdown and reload end it instead of letting later rounds start. In f9, `x`
  on that root row stops the whole run.
- Hand an operator-run `/flow` or `/orchestrate` result to the supervisor's NEXT turn as a passive,
  fenced message bounded to 12k characters, beside the existing card.
- Generate the `council` strategy catalog from the registry: a `Strategy` may declare `when`, `roster`
  and `required`, and the tool description renders one line per strategy. A call missing a `required`
  param (`judge`, `compete` without `params.judge`) is refused up front, before any run, tree row or
  model picker. The standing brief gains one decision-class line (contested fork -> magi, rival complete
  answers -> judge, rival implementations -> compete, N items -> map, draft + critique -> critic-loop,
  fixed stages -> flow).
- Add a peek/result poll guard and a long-sleep guard, both under `config.nudge`
  (`PI_PERSONA_NUDGE=off` disables them). A repeated `intercom peek` or `result` on a still-running run
  whose answer has not changed is refused, then asks Pi to end the turn; a leading long `sleep`/`Start-Sleep`
  is stopped while background children run or are being launched (interactive only). `steer` and `stop`
  reset the poll guard.
- Deliver a `delegate` `tasks` fan-out as ONE completion follow-up when its last member settles, with
  every failed leg named on its own line, and show a `delegate · N legs  k/N settled` header row for
  fan-outs of two or more legs. A fan-out receipt maps each run id to its call-sign; an unknown id on
  `intercom result`, `steer` or `stop` lists the known runs.
- Add `intercom stop { to: "all" }` and an f9 `X` stop-all (press twice; the first press states the
  count). Runs already stopping are skipped, never force-cleared in bulk. `stop all` covers every tracker
  run, `council` and `flow` included; `X` counts and signals every stoppable leaf and every run root that has a stop handle.
- Add `running for <duration>` to a running run's peek line (omitted while queued).
- Add a restore notice: a reload, in-session resume or `pi -c` tells the supervisor once, through a
  passive next-turn message, which runs, timers and monitors did not survive, and run ids continue
  instead of restarting at `run-1`.
- Show the gated phase's output (12 lines) and what runs next at a flow checkpoint, with Reject as the
  default. `/flow` and the supervisor brief list flows with descriptions, tagging gated flows.
- Label `fanout`, `synthesize` and `map` sections by lens or item (`reviewer · SECURITY`,
  `item 2: <text>`); `structured.results[i].member` carries the label when it differs from the agent.
- Add `scripts/wake-smoke.mjs` (`LIVE_MODEL=<provider/id> npm run smoke:wake`): a manual, token-spending
  live check that an interactive 3-leg fan-out gets one automatic wake with no peek, timer or sleep
  polling before it.
- Make `drive.ts` exit non-zero when the requested persona is not installed, and point F8 and `/doctor`
  at `/persona seed` when no personas are installed.
- Add the legacy seed digests for `elite` v1.12.2-v1.14.0, `swarm` v1.14.0-v1.14.2, the MAGI cores
  v1.11.0-v1.14.0, and v1.17.1 `dev`, `planner`, `researcher`, `verify`, `swarm`, `judge` and `magi`,
  with a release guard test that prints the missing row.
- Add the `architect` agent: a read-only planner (`read`, `grep`, `find`, `ls`) for ONE change that
  returns Goal, Non-goals, Steps (owner and acceptance check each), Risks and Open decisions, and
  never edits. A new `design` team pairs it with `reviewer` as the `critic-loop` generator and critic.
- Add a CORRECTNESS lens (logic, off-by-one, races, null handling, unhandled errors, broken invariants)
  as the first member of the `review` team, so `audit`, `deep-review` and every `synthesize` panel
  now run four lenses: correctness, security, performance and tests. A user copy of `teams.yaml`
  (`~/.pi/agent/persona/teams.yaml` or project `.pi/teams.yaml`) keeps its own `review` roster, so add
  the CORRECTNESS member there by hand; the new `design` team resolves from the builtin layer.

### Changed

- Update the four Pi development SDK packages together to 1.3.0, TypeBox to 1.4.2 and the locked
  Node 22 typings to 22.20.5. Update the pinned setup-node, Scorecard, upload-artifact and CodeQL
  Actions to their reviewed upstream releases; keep the Pi 1.0.0 host floor and optional peers.
- Frame the hand-off as the supervisor's role: it holds the objective, the plan and the judgement, and
  anything simple or mechanical goes to a leg so its context stays on the task. The standing brief says
  so (what fits in one tool call stays inline) and adds one sizing rule: call `models` once at the start
  and give every leg a `model` of the supervisor's own provider, the lightest that can do the job.
  `dev`, `elite` and `swarm` carry the same wording. The by-hand reminder lands sooner (3 substantive
  calls and ~1k tokens, was 5 and ~2k), names four delegate targets (those the active persona's own
  prompt mentions first), and lists the session provider's models (up to 10, nothing persisted).
  `models` marks the session model with `(you)`.
- Esc no longer aborts an interactive `council` or `flow`: stop it from f9 (`x` on its root row, `X`) or have the supervisor `intercom stop` the run.
  A mistyped council strategy or roster now fails in the completion follow-up instead of as an immediate
  tool error. Persona `council:` defaults and the pre-turn `orchestration:` path are unchanged;
  `/orchestrate` and `/flow` stay inline and operator-driven.
- Stop crediting streamed tool output as child progress (reverses the 1.17.1 liveness credit). A run
  advances only on assistant output, tokens, turns or a completed tool call (`madeHeadway`), so a
  chatty long-running tool (`npm run dev`, `tail -f`) raises the operator-only stall card; nothing is
  killed and the model is not woken. A council or flow run is credited per leg. The idle-timeout failure
  now says to raise the leg's `timeoutMs`.
- Rewrite the eight bundled personas (`audit`, `dev`, `judge`, `magi`, `planner`, `researcher`, `swarm`,
  `verify`) into one shape and size (1.2-2.5 KB bodies) and register their v1.17.1 copies as migratable.
  `swarm` declares `ownership` (`enforce` is opt-in), `audit` requires briefs, `verify` requires fresh verification, and
  `dev`/`planner` name real delegate targets instead of teams.
- Show a tracked council/flow in peek by tokens only (no false "0 turns"), name the panel on council
  cards (the team, or the ad-hoc members), and have background-run receipts tell the supervisor not to
  sleep, poll, peek or arm a timer, but to end the turn.
- Build the legs of a background council/flow with `async: true` (`TrackedRun.background`), so a
  coached leg's `contact_supervisor` ask can block while the supervisor is idle.
- Make the headless `timer`/`monitor` arm results and the `[Session wakes]` tail say the wake lands only
  if it fires before the turn settles, and reword both tools as wake sources, not polling.
- Key flow resume on flow + task + cwd, and clear only the finished run's journal lines. A rejected
  checkpoint is a stop, not a failure: the run settles `stopped`, keeps the gated plan, and reports
  `flow stopped · checkpoint <id>` (`ok` stays false, so mandatory flows still fail closed).
- Treat `flow` as a hand-off in the delegation nudge: a successful flow resets the by-hand run and a
  failed one gets no re-dispatch checkpoint. The persistence note now says to verify directly or
  re-dispatch with a sharper brief.
- Keep a MAGI core's round-1 vote when its reflection leg fails (other than a stop), and name the keep
  and any budget-skipped reflection in the ruling footer.
- Raise the `PI_PERSONA_ASYNC_RETAIN` default from 25 to 64, the `tasks` cap, so one call cannot evict
  its own early finishers.
- Trim policy prose the per-turn brief already carries from the `delegate` description, and replace the
  hand-written Patterns and Strategies lines in the `council` description with the generated catalog
  (about +140 tokens).
- Register the 1.14.2-1.17.1 `elite` and 1.14.0-1.17.1 `audit` seeds as migratable, so untouched
  installed copies pick up the new prompt wording automatically.
- Clip a `timer` label longer than 120 characters (ending in `…`) instead of keeping it unbounded.
  The clipped label is what `timer list`, the arm receipt, the fire follow-up and the agent-tree row
  show.
- Make `reviewer` the critic of plans and documents as well as code: a PLAN lens (a missing step, an
  unverifiable claim, an unowned risk, a check that cannot prove its step) and a verdict rule that is
  deliberately not strict, `LGTM` whenever nothing must-fix remains, with nits listed as optional.
- Give `planner` a declared `council:` default, the `design` loop (`architect` drafts, `reviewer`
  critiques, two rounds), and say so in its method; a fork evidence cannot settle still goes to
  `council` with `strategy: "magi"`. Migrating a pristine v1.14.0-v1.17.1 `planner` seed now installs
  the `architect` agent it needs.
- Shorten the bundled prompts for less context per leg, keeping every rule and the pinned persona
  structure: `dev`, `swarm`, `planner`, `researcher`, `audit`, `verify`, `magi` and `judge` now sit at
  about 2.0-2.3 KB; `operator` (4.2 KB to 3.0 KB), `research`, `reviewer`, `verifier` and the MAGI cores
  are tighter and say **BE BRIEF. BE CLEAR.** The two surrender markers and the runtime-scan sentence
  in `operator` are unchanged.

### Fixed
- Diagnose missing hashed Pi host bundle modules as local host failures on both engines, preserve
  the original error and explain recovery in a fresh Pi process with the same provider/model.
  These failures no longer trigger provider/model recovery; aborts and timeouts retain precedence.
- Keep partial `synthesize` panels explicit: report failed or empty gatherers to the merger and
  in the final output, headline and coverage metadata, so a missing review lens cannot look complete.
- Normalize JSON-string `tasks` in the live wake smoke with the delegate tool's existing parser;
  keep its three-scout, result-marker, single-wake and no-polling checks.
- Keep read-only research fan-outs admissible when the agent declares a default `writeSet`:
  only effective writers inherit that default; explicit caller ownership keeps its existing checks.
- Keep model-sizing guidance consistent with the active persona's tool permissions and the host's
  active tools; do not direct a supervisor to call an unavailable `models` tool.
- Let stopping a background council or flow dismiss its initial model picker and release the run
  without saving partial or late selections. Serialize automatic model setup with checkpoint dialogs
  so concurrent runs cannot displace one another's prompts.
- Resolve loose `delegate` model names more forgivingly: a `provider/loose-id` pin matches inside
  that provider (`claude-pro-max-native/opus-4-6`), version dots and dashes are interchangeable
  (`opus-4.6`), and an unknown name lists the session provider's models first instead of the
  catalog head.

- Stop a failed `flow X` on task A from silently resuming its finished phases under `flow X` on task B.
- Stop run ids restarting at `run-1` after a reload or resume, which let `intercom result run-1` return
  an unrelated run.

### Removed

- Remove the `delegate` `sync` and `async` parameters. Interactive sessions always run `delegate` in the
  background and deliver each result as a completion follow-up; headless `pi -p` always blocks and returns
  results inline.
- Remove `intercom wait` with its `sync` and `timeoutMs` parameters: a finished child wakes the supervisor,
  and `intercom result { to: runId }` retrieves a settled run.
- Remove the headless one-shot stall wake. Stalls are operator-only cards and never wake the model;
  `PI_PERSONA_PEEK_MS` drives only the stall card and the unread-message wake.

## [1.17.1](https://github.com/AeonDave/pi-persona/releases/tag/v1.17.1) - 2026-10-20

### Added

- Add `/persona-settings`, a dedicated TUI/RPC editor for pi-persona preferences, persona model
  assignments, and diagnostics, plus `/persona-settings show` for a read-only headless report. The
  full-page TUI supports filtering, resetting a saved override, and opening model settings.
- Persist preferences, per-persona model assignments, and the remembered persona in one versioned
  `<agentDir>/persona/settings.json`. On first migration, the retired model and state files are
  imported and unchanged originals are archived as `.migrated` when safe; failed or unsafe
  migration keeps the source files and reports a warning.
- Let users select a model-settings owner and profile explicitly without activating it. Model
  assignments affect future runs; inline pins remain read-only, and resetting removes only the
  saved override. Public environment overrides retain startup precedence; scalar preference changes
  wait for a Pi restart or native `/reload` (not `/new`) and are never auto-reloaded.
- Keep persona-selection revisions separate from unrelated settings saves so companion memory scopes
  can follow explicit re-selections without mistaking model edits for persona switches.
- Include the loaded Mind/Flow companions in the same panel and preferences file, using optional
  public-bus discovery rather than hard plugin dependencies. Keep Skill Optimizer separate and
  preserve per-run `--no-flow` and the existing shared service's lifetime.

### Fixed

- Count streamed textual tool output as child liveness without adding tool output to the assistant
  transcript. Queued delegates start their stall window only after concurrency admission.
- Keep interactive stall episodes operator-only and expandable. Headless runs receive at most one
  successfully delivered stall wake per run lifetime; real progress still re-arms operator episodes.
- Reject malformed UTF-8 settings and migration inputs rather than silently replacing bytes during
  a save. Preserve invalid originals and keep concurrent preference/model edits in one safe store.

## [1.17.0](https://github.com/AeonDave/pi-persona/releases/tag/v1.17.0) - 2026-10-19

### Added

- `/persona models [council-persona]` refreshes the host catalog and reopens model selection for
  the active caller's council participants, preserving cancelled choices, unrelated assignments,
  and explicit inline model pins. No supervisor switch or model request is required.
- A hermetic installed-host Pi 1.3.0 qualification script covers real command dispatch, assignment
  persistence, custom-message starts and missing-auth council recovery without network requests.

### Fixed

- Publish terminal progress for single delegates before removing their tree node, preserving `done`
  status in Flow and other telemetry consumers.
- Preserve Exocom reply references and optional target-correlated transport IDs while keeping each
  queued/terminal telemetry row stable; retain bounded broadcast delivery receipts.
- Report an exact acknowledged broadcast receipt as delivered even when failures for other peers
  exceed the retained sample; recipients without exact evidence remain conservatively unknown.
- Classify Pi's `No API key found for <provider>` diagnostic as a provider failure in both engines,
  allowing the existing single main-model recovery for councils/strategies/flows. Ordinary delegate
  provider pins remain strict; aborts, timeouts, contract and agent failures remain terminal.
- Report a refused persona model switch instead of silently recording an override when Pi rejects
  it for missing authentication; keep the actual session model and restoration state intact.
- Remove a timing race from the supervisor-ask telemetry test: verify the persisted timeout
  transition history rather than polling a transient 20 ms state through asynchronous disk writes.

## [1.16.3](https://github.com/AeonDave/pi-persona/releases/tag/v1.16.3) - 2026-10-13

### Fixed

- Reject Pi `+name`/`-name` tool modifiers in agent and per-run allowlists before either engine
  starts. Those selectors are literal allowlist entries in pi-persona; Pi 1.2 instead applies them
  to its default tools. Use `deny` or `excludeTools` for denials.

## [1.16.2](https://github.com/AeonDave/pi-persona/releases/tag/v1.16.2) - 2026-10-08

### Fixed

- Keep routine async check-ins visible as durable, expandable operator status entries without starting
  model turns; completion, ask, unread-message, and newly-stalled follow-ups remain actionable wakes.
- Show periodic status while the supervisor is busy, without consuming pending actionable messages.
- Keep stall/message delivery independent of status-card persistence failures and report those failures
  non-fatally. Align supervisor guidance and documentation with the status-only check-in contract.

## [1.16.1](https://github.com/AeonDave/pi-persona/releases/tag/v1.16.1) - 2026-10-06

### Fixed

- Publish the real pending-supervisor-ask state as `agent.updated` telemetry for Flow. Refresh it on
  ask delivery and reply/timeout/cancellation settlement, without duplicate events or text-based
  guesses; queued and terminal state remain authoritative.
- Make the native offline codemode harness await extension shutdown before deleting its temporary
  profile; SDK `dispose()` alone does not flush the extension's telemetry writer.

### Packaging

- Add the npm author and focused Pi gallery keywords; align the banner preview and pinned install
  examples with this release.

## [1.16.0](https://github.com/AeonDave/pi-persona/releases/tag/v1.16.0) - 2026-10-03

### Compatibility

- Require Pi ≥ 1.0.0 and Node.js ≥ 22.19. Update the development cohort to Pi 1.0's four coordinated
  host-package pins and qualify its SDK and tool lifecycle. Pre-1.0 Pi hosts are no longer supported;
  the host packages and TypeBox remain wildcard peers supplied by Pi, not bundled runtime copies.
- Update the live control harness to use Pi 1.0's session `modelRuntime` through the public
  `ModelRegistry` facade instead of the removed session registry property.
- An authored `council.members` field is now validated. Older malformed fields that were ignored
  must be corrected or removed; council calls fail with the field diagnostic instead of selecting
  an unrelated fallback panel.

### Fixed

- Reserve mandatory downstream child slots before optional model recovery in `map`, `pipeline`,
  `critic-loop`, and `council-rounds`. Provider outages no longer spend the slots needed by later
  workers, verifiers, steps, or rounds and turn completed work into a run-fatal admission error.
- Pass live supervisor-ask state to the `intercom peek` tool, including untargeted peeks; a child
  waiting for its supervisor is not reported as stuck. Collapsed steer receipts identify the run.
- Honor members-only council profiles for active and explicitly selected personas, including their
  params when MAGI is selected explicitly as the same default strategy. Evaluate each configured
  agent-model lookup once.
- Carry persistence checkpoints through nested codemode reports when their `[BLOCKED]`/`FLAG:
  UNKNOWN` marker is relayed to the model. Suppressed nested output stays unchanged; only the outer
  visible result receives the checkpoint and its expandable card.
- Surface telemetry cleanup/write diagnostics without requiring debug mode; diagnostics remain
  non-fatal. Failed admission removes only the empty directories created by that attempt.
- Release a telemetry writer lease after its terminal writes finish without waiting for the shared
  retention sweep over unrelated sessions; explicit maintenance joins remain available.
- Harden the exported council-preset expansion boundary with normalized strategy names and the
  same strategy/roster/params allowlist as the JSON loader; validated authored members remain intact.
- Resolve live tree and telemetry model labels for auxiliary actors through the same role-specific
  participants as the picker, including inline model pins and repeated SDK keys. Ambiguous short
  role hints omit an uncertain model rather than attributing a different participant's choice.

### Changed

- Make general council guidance proportionate while preserving MAGI and Judge's specialized focus;
  all eleven strategies remain available through the same tool. Add ephemeral inline council members
  and specialized external actors without creating persona/team files.
- Include role-specific members and external arbiters in model selection; respect configured models
  and remember prompts per participant rather than suppressing later teams for the whole persona.
- Recover model/provider failures across strategies and flows once on the supervisor's current model,
  including unavailable saved or pinned choices. Remove MAGI's peer-model substitution; report the
  switch, account both attempts, and preserve child/token limits and cancellation.
- Use worker aliases in async launch cards and targeted Intercom call headers, matching the live tree.
  Persist display identity in tool results so history remains readable after reload or tracker eviction;
  routing still uses run IDs, with a secondary ID shown when aliases collide.
- Show the accepted steering message as a compact preview, with Pi's expand-key hint for the full
  message and diagnostic run ID. Replace repetitive soft-request/cancellation boilerplate with a
  concise queued receipt; steering remains a request, not proof of execution or cancellation.
- Make context-burn checkpoints aware of Pi's nested-tool metadata: raw inner results do not
  consume the model-visible output budget or receive invisible reminders. Permission gates,
  telemetry and genuine successful hand-off resets still apply inside codemode.
- Show an immediate async completion banner with the worker's display name, including successful
  runs. The semantic report still arrives once through the idle-gated completion path, and a failed
  UI notification cannot swallow it.
- Replace the child watchdog test's load-sensitive kill-latency assertion with an observed blocked →
  released → idle-timeout barrier; preserve the two intentional Windows-only skips.
- Clarify that automatic background completion follow-ups and end-turn guidance are the intended
  async default: continue independent work, and do not monitor or join all workers when they are the
  only remaining work. `intercom wait` now snapshots without blocking by default in interactive/RPC
  sessions; `sync: true` opts into its bounded join, while headless remains blocking by default and
  `sync: false` opts out. Snapshots collect only already-settled reports, leaving running work active.
  Queued steering does not preempt an explicitly blocking join. A real Pi 1.0 SDK test with a local faux provider characterizes steering becoming
  dormant when delayed input hooks outlast the active run. No unsafe input-triggered join abort ships.
- A council call that switches strategy no longer inherits unrelated profile params; params continue
  to merge when the selected strategy is unchanged, and unknown explicit keys still warn.
- Show live supervisor asks as `waiting for supervisor`, rather than stalled, in the tree, F9 and
  peek; refresh council parent clocks on child progress. A waiting worker becomes eligible for
  stall detection again when its ask settles. Steering an already-settled run points to its result.
- Add age-based telemetry cleanup with a 30-day default; see
  [`docs/TELEMETRY.md`](docs/TELEMETRY.md) for the retention contract.
- Reuse one tree snapshot per F9 list redraw for rows, selection and waiting state; remove an
  unreachable delegate-title branch and distinguish event liveness from proof of useful progress.
- Align the README and technical guides on async snapshots/joins, steering delivery, model-selection
  precedence, members-only councils, and automatic `map` verifier headroom.

After updating, let active workers settle and restart Pi (or use `/reload`). `/persona reload`
refreshes definitions, not extension code. Existing custom personas and provider pins are preserved.

## [1.15.2](https://github.com/AeonDave/pi-persona/releases/tag/v1.15.2) - 2026-09-28

### Distribution

- First npm publication on 2026-09-29 as `@aeondave/pi-persona@1.15.2`, with the same runtime
  version. The existing GitHub tag is unchanged; npm adds scoped package metadata and installation
  instructions. The registry's `gitHead` identifies the packaging commit.
- Declare Pi-provided packages and TypeBox as wildcard peers, with pinned development copies only.
  Explicitly allowlist public documentation and selected artwork; exclude drafts and development
  harnesses from the npm tarball. Add the gallery banner and F8 persona-switching video preview.
- Lead the README and package description with supervised multi-agent orchestration, live steering,
  and cross-session collaboration; personas configure that workflow.

### Fixed

- Add stable supervisor-side runtime guidance against repeated identity/prefetch acknowledgements,
  including resumed sessions and custom/replace personas without the optional spine. The naming
  bootstrap now explicitly ends at the successful tool action. No extra corrective turns are injected,
  no history is rewritten, and explicit user questions or unresolved actions remain actionable.
- Replace conversational naming confirmations with a neutral saved/unchanged handle receipt, shared
  by the model-facing result and the visible renderer.
- Label async progress token counts as cumulative input/output rather than leaving them open to
  interpretation as current context usage. Routine updates distinguish status from a new user task.

### Changed

- Delegation, failed-hand-off, and persistence nudges are now compact labelled checkpoints with an
  explicit trigger and action. Token counts are identified as estimates, session-bound work is
  separated from delegable work, and each synchronous checkpoint is mirrored from its semantic tool
  result into a durable, expandable TUI-only card. This keeps it visible even when a tool renderer
  suppresses result content without duplicating it into model context or triggering another turn.
- Refresh the README with a clearer installation guide, the Prism banner, and an illustrated
  supervisor/worker workflow.

After updating, let active delegated runs settle, then restart Pi or use `/reload` before the next
user turn. `/persona reload` refreshes persona definitions, not extension code. Existing chat
history is preserved; the runtime guidance discourages repetition without filtering model output.

## [1.15.1](https://github.com/AeonDave/pi-persona/releases/tag/v1.15.1) - 2026-09-20

### Changed

- Development validation now uses the current Pi `0.85.1` packages, TypeBox `1.3.34`, and the
  current Node 22 tooling line while retaining the supported Pi `>=0.83.0` runtime floor.
- Release metadata is now guarded as one version set across the package manifest, lockfile,
  telemetry producer, changelog, and README install pin.

### Fixed

- A chosen session identity is no longer re-injected as a hidden user-like message before every
  provider request. The context hook now emits only the actionable, pre-name bootstrap, preventing
  tool-loop continuations from narrating repeated identity confirmations.
- Repeating `agent_name` with the active handle reports it as unchanged instead of announcing a
  fresh identity again.

## [1.15.0](https://github.com/AeonDave/pi-persona/releases/tag/v1.15.0) - 2026-09-18

### Added

- Live elapsed-time clock and a stall badge (`⚠ stalled <duration>`) on every running row in the
  agent tree and the F9 overlay; cancelling a worker now marks its row `stopping…` immediately, and
  a stop that cannot be applied says so instead of doing nothing. A row that is only queued (not yet
  running) no longer shows the stall badge.
- A warning toast announces a provider-fallback reroute (`<agent>: <from> failed, retrying on
  <to>`) instead of switching silently.
- A non-worktree leg's result now gets a "files changed" report appended: every path `git status`
  saw change while the leg ran, flagging anything outside the leg's own declared `writeSet`. Costs
  two `git status` spawns per leg (down from four — the repository root is resolved once and
  reused, skipping a redundant `rev-parse` gate); `PI_PERSONA_LEG_CHANGE_REPORT=off` disables it.
- A supported Pi host version floor (0.83) is declared once and enforced consistently:
  `peerDependencies`, `/doctor`'s new `pi: <version> (requires ≥ 0.83.0)` line, and the README.
- `exocom_status` (tool) and `/exocom` (command) now show who owns what in the current Exocom
  scope: your claims, peers' claims, and asks waiting on either side.
- A `write`/`edit` whose path lands inside a peer's open Exocom claim is now blocked once with a
  reminder to coordinate (`exocom_ask`) or claim the path first; the identical retry is allowed
  through.
- The `map` strategy gains two declared params: `ownership` (`"off"`/`"declare"`/`"enforce"` —
  ignore, record, or gate on the splitter's per-item write-set before any worker spawns) and
  `verify` (an opt-in, read-only reviewer pass per completed item), plus an always-on per-item
  status ledger (`structured.items`: `completed`/`failed`/`not-run`) both params report into.
- `npm run smoke:exocom` runs the Exocom comm-plane smoke script, now checked against
  `InboundDeps` and carrying a semantic-frame check.

### Changed

- Agent-tree UI work is now bounded to the terminal's 16 ms frame cadence: structural fan-out and
  streamed progress share one sticky-widget composition, unchanged widget/status publications are
  suppressed, the F9 overlay rebuilds lazily on the next paint, and tree rendering indexes the
  hierarchy once instead of rescanning the whole fan-out for every row. Explicit stop feedback and
  shutdown clearing remain synchronous.
- The idle and startup watchdogs now stay armed for every child, coaching or not, and consult the
  bus (in-process) or the broker (child-process) for a live pending ask before closing a silent
  leg — re-arming while a supervisor reply is genuinely pending, closing it once the silence is
  real. The hard wall-clock cap (`PI_PERSONA_AGENT_MAX_MS`) remains the one unconditional backstop.
- `SupervisorBroker` consolidates the supervisor host's lifecycle into one class: a failure now
  warns once instead of repeatedly, children spawn bus-less while the broker is down rather than
  failing outright, and `/doctor` reports the broker's real state.
- Every Exocom surface that renders a peer-authored field (the status view, the write-guard
  warning) now goes through one shared sanitizer; the write guard also matches an absolute path
  against a claim correctly and bounds how many paths a single warning names.
- Internal deduplication with no behavior change: `delegate`'s unknown-agent/contract error text,
  the broker client's ask/list reason text, `SupervisorBroker`'s state reads, `AgentTree`'s
  add/update field copy, `spec-preflight`'s failure-result skeleton, the agent overlay's
  hint/notice rendering, and every capped-list rendering now share one helper each; a few dead
  exports and some `/doctor` wording were tidied along the way.

### Fixed

- The engine's unknown-agent/unknown-contract preflight is now one shared module; a
  contract-not-found error names the installed contracts, and `delegate` rejects an unknown
  `outputContract` before spawning anything, checked across a whole parallel batch.
- Worktree git operations now run asynchronously, so an isolated leg can no longer freeze the host
  session; worktree cleanup is also guarded so a cleanup failure cannot take the run down with it.
- A dropped broker connection now fails fast, and the bridge reports `⇄ offline` instead of hanging
  on the next ask.
- `exocom_wait` now wakes a waiting supervisor as soon as the peer it was waiting on leaves the
  pool, instead of waiting out the full timeout.

### Removed

- `RunLimits.maxDepth` had no runtime reader — nesting depth is actually enforced structurally (a
  child registers no `delegate`/`council`/`orchestrate`/`flow` tool and self-disables under
  `PI_PERSONA_DISABLE`); the docs now state that mechanism directly instead of a limit nothing
  enforced.
- Dead code: the unread Exocom ledger wake, `waitMatches`, and the `displayNameFor` alias.

## [1.14.2](https://github.com/AeonDave/pi-persona/releases/tag/v1.14.2) - 2026-09-08

Pi Persona now prompts sessions to choose a personal name before their first task or incoming
Exocom request, instead of displaying the persona role as their identity. The README puts
installation and everyday use first.

- Persist session names across persona switches and resume, with distinct provisional handles
  before a name is chosen. Standalone sessions use `agent_name`; Exocom sessions share the same
  identity through `exocom_name`.
- Cover first-message Exocom wakes, refresh peer presence and outgoing names after renaming, and
  allow identity metadata updates while a work question is pending. Existing tool denials and work
  obligations still apply.
- Pass supervisor-assigned worker names into the first prompt and peer labels on both in-process
  and child-process engines.
- Reject an unknown explicit `critic-loop` roster with an actionable error instead of silently
  selecting a different team.
- Clarify data-preservation, service-impact, and confirmation requirements in the bundled
  assessment and evidence-review prompts.
- Upgrade exact, untouched 1.14.1 copies of those two prompts on restart, including LF and CRLF
  installations; customized copies remain unchanged.
- Shorten the README from 488 to 159 lines, add Git URL installation and release pinning, and move
  APIs, configuration, and recipes into `docs/REFERENCE.md`.

## [1.14.1](https://github.com/AeonDave/pi-persona/tree/v1.14.1) - 2026-09-06

*No GitHub release was published for this tag; summarized from `git log v1.14.0..v1.14.1` instead
of `gh release view` (see the task report for detail).*

- Rewrote the runtime prompts of the security chain (`elite`, `operator`, `evidence-verifier`,
  `reviewer`, `research`, `scout`) in plain professional language — the method, delegation
  grammar, evidence discipline, target-egress invariant, and verification loop are unchanged, only
  the vocabulary is.
- Renamed the elite council roster `offensive-assurance` → `evidence-assurance` across the persona,
  `teams.yaml`, the README, and its unit test.
- Kept the constraints the vocabulary rewrite had softened: authorization/scope statements, the
  named-skills-only public-reference-code rule, the auth-material reuse check across every
  reachable service and principal, and the reviewer's standard injection/SSRF vocabulary. Routing
  targets that had become unresolvable are named again.
- MAGI cores: rewrapped `melchior`, gave `casper` the same closing rationale as its siblings, and
  clarified that confidence is the core's own 0.0–1.0 certainty rather than a template placeholder.
- Shortened the README from 604 to 488 lines, table-first, pointing at `docs/` for the long form.

## [1.14.0](https://github.com/AeonDave/pi-persona/releases/tag/v1.14.0) - 2026-09-06

Pi Persona can now wake a supervisor when a background job finishes or a program reports an event.
This release also strengthens delegation cancellation, bounded messaging, and the everyday persona
experience.

### Event monitoring and time awareness

- New `monitor` tool: `exit` mode reports job completion; `output` mode consumes event lines from
  file, log, system, or service adapters. Events are fenced, bounded, coalesced, and delivered at
  an idle turn boundary.
- Monitor defaults: one event and a ten-minute deadline; limits of eight active watches, twenty
  events per watch, and twenty-four hours. Cancellation stops the owned process tree and removes
  queued wakes. Both `monitor` and `bash` permissions are required.
- Fresh UTC/local clock context on every run without continually rewriting the cached system
  prefix; `timer now` refreshes the clock during a long run.
- Timer date-times without a timezone are rejected. Alarm confirmations use the scheduler clock,
  and wake notices distinguish due and observed times.

### Delegation and communication reliability

- In-process startup is covered by cancellation and deadlines, including delayed session creation
  and cleanup. The concurrent child guard stays held until outstanding initialization settles.
- The SDK enforces concurrency admission for every agent call, including direct parallel launches;
  queued and active work respects cancellation and budget checks.
- Intercom distinguishes retained messages from settled run results. Inbox and retention bounds
  protect outstanding questions; timeout, disconnect, cancellation, and broker ask settlement
  release their resources.
- Late asks and cancelled waits no longer leave stale notifications. Peer messages have explicit
  size bounds, and communication failures retain useful diagnostics.
- Overlay regression checks bound the amount of text reprocessed during streaming, keeping the real
  rendering and output checks while removing dependence on CI hardware speed.

### Persona experience

- Refined `dev`, `planner`, `researcher`, `swarm`, `audit`, and `verify` defaults, with clearer
  hand-offs, verification, progress reporting, and proportionate scope.
- Exocom prompt guidance follows each permitted action and distinguishes external workspace
  membership from a denied claim permission.
- Research workers create durable artifacts when requested or useful for reuse. Exact-pristine seed
  migrations preserve customized persona files.
- Added the experience and monitor guides, plus a persistent RPC monitor smoke harness.

## [1.13.4](https://github.com/AeonDave/pi-persona/releases/tag/v1.13.4) - 2026-09-05

- Opened the tool-start status vocabulary: `tool.started` no longer requires the literal word
  `running` — the wire contract's allowlist became a denylist, so a start event may name its own
  in-flight state, but may not claim to already be over. `tool.finished` stays closed so the
  consumer can always close the call.
- The shared conformance corpus stays byte-identical with pi-persona-flow; both new cases were
  proven RED against the previous predicate in both repos.

## [1.13.3](https://github.com/AeonDave/pi-persona/releases/tag/v1.13.3) - 2026-09-05

Patch release hardening the data-root migration 1.13.2 introduced, after an adversarial pass
reproduced four defects by running the migration against constructed filesystem states.

- The destination side is now `lstat`'d after `mkdirSync`, so a planted or stale link below the
  current root can no longer carry files through it and delete the legacy original.
- Fixed a false "could not remove" warning per migrated file under concurrency: the source itself
  is asked whether it is still there, instead of trusting an ambiguous Windows errno.
- The "this is not data loss" branch no longer leaves a silent Exocom outage: a link this run
  created is now undone and the entry reported `kept`, restoring the exact pre-run state.
- `docs/TELEMETRY.md` now names both roots for v1 flow logs, since the migration relocates that
  subtree with everything else.

## [1.13.2](https://github.com/AeonDave/pi-persona/releases/tag/v1.13.2) - 2026-09-04

Patch release that consolidates the agent-dir storage on a single root — Exocom and the broker
still wrote `<agentDir>/pi-persona` while persona data had long since moved to
`<agentDir>/persona`.

- Moves Exocom's workspace rendezvous (registry, ledger, `agents/`) under
  `<agentDir>/persona/exocom/<workspace-hash>/`, the durable `exocom/codes/` join-code aliases and
  their `.used` reservations, and the POSIX broker socket directory (the Windows named pipe is a
  pipe name, not a path, and is unchanged). Folds an existing `pi-persona` root in once at
  activation, before anything opens the rendezvous or the socket, and reports the result through
  `ui.notify` and a `/doctor` line.
- Migration is atomic, no-clobber, and resumable per file (link then unlink); a name the new root
  already owns keeps that copy and leaves the legacy copy on disk; non-regular entries (a stale
  socket, a symlink) are never followed, copied, or removed; a filesystem without hard links falls
  back to copy-then-unlink; every failure is a per-entry warning, never a startup throw.
- Upgrade note: Exocom has no dual-read, so restart every live Pi as part of the upgrade, or old and
  new sessions form two disjoint rendezvous.
