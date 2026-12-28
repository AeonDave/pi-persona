# Timers, monitors and scripts

The supervisor receives a UTC and local clock snapshot when a run starts, alongside the original
session start and elapsed duration. The precise clock arrives as hidden model-visible context,
preserving the cached system prefix. During a long run it can call `timer` with `{"action":"now"}`
to refresh the timestamp; session age arrives with each run's clock message. This is sampled
wall-clock time, not a continuously updated model sense.

Use `timer arm` for a known time. Use `monitor arm` when a program can report the event you care
about, never one whose only job is to elapse time. Sub-agent completions and Exocom messages already
wake the supervisor automatically, so neither tool should wait on them.

## Background programs

Use `script` for asynchronous one-shot commands. It returns immediately and delivers the exit
status and bounded stdout/stderr when the supervisor is idle. Both executable arguments and inline
shell source are supported:

```json
{"action":"run","code":"npm test","label":"test suite","timeoutSeconds":900}
{"action":"run","command":"python","args":["-u","-c","print('ready')"],"label":"Python job"}
```

Inline `code` uses Pi's configured shell and its command transport (arguments, stdin or the child
environment). Windows Git Bash receives the complete script through the environment. `command`
and `args` execute an installed program with literal arguments. Choose exactly one form; inline
PowerShell or another interpreter can use its executable and arguments. On Windows, `.cmd` launchers
such as npm use the `code` form or an explicit shell. Programs resolve through the inherited PATH;
this runner does not import Pi's private shell environment helpers. A short `label` is required.
`script list` lists active executions, `script stop { id }` stops one process tree and removes its
queued completion, and `script result { id, full: true }` reads the retained log. These are model
tool calls; a natural request such as “run the tests in the background” is sufficient.

Scripts share the monitor process lifecycle, but have independent IDs, admission and log history.
Their limits are eight concurrent executions, a ten-minute default deadline and a twenty-four-hour
maximum deadline. Their session archive has the same bounds described below, under the separate
`pi-persona-script-log` entry type. Shutdown/reload stops scripts and preserves available diagnostics.
If a completion or timer/monitor event was still queued, the restored session reports discarded
notifications separately from processes that were still active. Read saved logs without restarting
already completed work.

`monitor` starts an executable with literal arguments in the current workspace and returns an id
immediately. There is no implicit shell. For shell syntax, pass a script file to the appropriate
shell. Windows `.cmd` launchers likewise need an explicit shell; a native executable or script
interpreter avoids platform-specific quoting.

`monitor arm` wakes the model on each nonempty stdout line the program prints (a file watcher,
filtered log tail, system-event subscription or service adapter). It takes no mode. To be woken when
a job exits, with its exit code and bounded output tail, use `script run`.

A `script`, `monitor` or worktree `verification` command settles when the launched program
exits. Output already buffered is read for at most 250 ms (measured once from the exit, never extended
by later output), then the pipes are released. A background process that still holds the output
(`server &`) is left running, its later output is not captured, and the exit event gains the line
`a background process still holds its output; output after exit is not captured`. It is no longer
tracked, so `script stop` reports no active script for it. Redirect it (`server >server.log 2>&1 &`) only
to keep its output or to avoid a write into the closed pipe. A `verification` command in that state is
an error, not a pass or a failure: the worktree is retained without export.

For example, start an existing event adapter that prints only meaningful state changes:

```json
{"action":"arm","command":"node","args":["scripts/watch-status.mjs"],"label":"status changed","timeoutSeconds":600,"maxEvents":3}
```

Adapters can use native file/system subscriptions, a program's streaming API, or inexpensive
polling inside the program when no subscription exists. The model does not run a polling loop.
Print one short event per line to stdout; send diagnostic chatter to stderr. Flush output promptly
(for Python, use `-u` or `flush=True`). Repeated identical lines are ignored for that watch.
Monitor stdout and stderr are captured automatically within fixed limits. For a complete, unlimited
transcript, keep using the program's own log file; monitor capture is bounded diagnostic evidence.

The model can continue independent work while a monitor runs. Events wait while it is busy and
arrive together at an idle boundary. When only the event remains, it should end its turn. Natural
requests such as “let me know when this build finishes” are enough; tool parameters are for the
model or an integration, not something the user needs to manage.

## Visibility

Timers, monitors and scripts appear under their own **Timers**, **Monitors** and **Scripts** groups
above the editor and in F9 / `/agents`, beside the existing sub-agent hierarchy. Click a group title
to collapse or expand it in Pi's alternate-screen mode; in F9, Space or Left/Right provides the same
control from the keyboard. The shared fold state lasts for the current extension activation.
F9 also includes an **Exocom** group of independent peers with read-only presence details. Peer
presence does not grant worker controls or imply that this session supervises them.

Each active program shows `◉ <label>  <id> · <output|exit> · <elapsed> · deadline in <remaining>` (`output` for a monitor,
`exit` for a script; `<id> · output · k/N events` as a monitor's events arrive), `⏰ <label>  <id> · fires in <remaining>` for a timer
(just `⏰ <id>  fires in <remaining>` when the timer has no label).
The countdown replaces the stall clock, so a quiet watch is never `⚠ stalled`. While a process runs,
its latest useful stdout/stderr progress is displayed on its row, including partial lines and carriage-return
progress updates. Tails ingest every chunk immediately; their display is updated at the existing UI
frame cadence instead of rebuilding the full row for every chunk. Terminal events and cancellation
include the final tail immediately. This is a bounded, sanitized UI projection: it does not create a
model wake or consume an output-event allowance. `⏎` opens the command, cwd, times, bounded live output tails and last 40 event
lines (monitor), or the fire time and message (timer); `x` cancels that
one item like `monitor cancel` / `timer cancel` / `script stop`. These are rows, not agents: no steer, `X` stop-all
skips them (`intercom stop { to: "all" }` likewise leaves them alone; cancel with `monitor cancel` /
`timer cancel` / `script stop` or `x`), and they never count as agents (the `persona-background` status gives them their own `monitors=` / `timers=` / `scripts=` counts) or reach agent telemetry. A finished row settles
and leaves like an async run: its final ✓/✗/■ goes to the tree change stream (telemetry excluded), not
to the screen.

## Session-owned logs and results

`monitor { action: "result" }` lists retained captures, including completed jobs; add `id` to read one.
The default read previews each stream separately. Above 4,000 characters it normally shows
the tail. It can also include the first recognized compiler, Rust, pytest, TAP or Go diagnostic
with nearby context, and fold repeated plain lines, numeric progress redraws and runs of
passing Cargo/Node tests. If the first excerpt would hide the last recognized diagnostic
in the original tail, the preview favors both diagnostic lines and the final summary over
nearby context. Long lines may still be clipped. The markers describe omissions, not test
verdicts. Use the actual process outcome. A diagnostic might be missing or resemble ordinary text.
`full: true` reads the complete **retained** capture without preview folding, not bytes
already discarded by the capture limit. Reading a `monitor` or `script` result does not consume a queued wake. Let the completion arrive instead of polling the archive.
`list` still lists only active watches. IDs are activation-unique so reload cannot confuse an old log
with a newly launched process.

The archive belongs to the **whole session tree**, not only the active conversation branch.
`result` can therefore list or retrieve a log from a sibling branch that is absent from the current
transcript. Branch navigation changes the transcript, not archive visibility or ownership. Both
retention budgets below are shared across all branches and remain shared after reload.

A terminal event or cancellation saves one bounded stdout/stderr snapshot and outcome as a custom
entry in the owning Pi session, without adding the raw log to model context or triggering another
turn. Each event has one transcript card, titled like a `timer fired · <label>` card:
`script exited · build`, `monitor timed out · deploy`, `monitor event · watch ended · status` or
`script cancelled · lint`, coloured by outcome and previewing the observed output. That card is the
wake the model received, so compaction keeps or drops card and model text together. Expanding it
with Pi's expand key shows the wake text followed by the run's complete retained stdout/stderr
capture while the archive holds it. The saved entry draws nothing while its wake is queued or on the
current branch. It becomes the card only when no wake exists there: a cancellation, a start failure,
a branch that never received the wake, or a wake discarded before delivery. A wake discarded while
the session runs (permission loss, stopping a finished-but-queued run, or a busy-backlog overflow)
leaves its entry hidden until the transcript is next rebuilt, for example on reload or resume.
No per-chunk session entries or sidecar files are written. Shutdown/reload stops processes and saves their available diagnostics; resume can read
the snapshots but never restarts the processes. A crash loses a running job's not-yet-saved capture.
The processes end with Pi, unless Pi itself was killed. On Windows with Git Bash, a program started by a
compound command (`bash job.sh; echo done`) can also outlive `script stop`, a deadline or a close. The
next start says that a command may still be running. In a non-persistent session, logs remain in memory only.

Deleting the owning session file removes its stored logs with it. Reload, ordinary shutdown and
context compaction are not deletion. Forking/copying a session can copy its historical log entries;
each copy then owns its own data, with no shared external file to orphan or delete accidentally.
Backups and exports may also retain copies; deleting the original session is not secure erasure
of those copies. Treat captured stdout/stderr as session data: printed credentials, signed URLs
and other secrets can be stored in the JSONL. Sanitize/redact sensitive output in the producing
program before capture. Display sanitization is not secret redaction; requesting `result` returns
the selected retained text to the model, even when it originated on a sibling branch.

Each capture retains the last 16,384 UTF-16 code units of stdout and stderr independently, plus at
most 16,384 code units of status text. Live F9 tails retain 4,000 code units per stream. The journal
admits at most 64 terminal records and a conservative 2 MiB cumulative serialized-data budget per
session (JSON escaping, metadata and envelope allowance included). Historical entries, even unknown
formats, consume that budget; reload does not reset it. Once exhausted, new captures remain only in
the bounded runtime history, and `result` explicitly reports the storage limitation. Truncation and
persistence failures never claim a complete or durable log.

## Lifetime and limits

- `list` shows active watches; `cancel` with the returned `id` stops the owned process tree and
  removes that watch's queued events. It never stops an unrelated job merely because its status
  is being observed by an adapter.
- Defaults are one output event and a ten-minute deadline. Limits are eight active monitors,
  twenty distinct output events per monitor, and twenty-four hours of lifetime.
- Exit, launch errors and deadline expiry produce terminal notices. Reaching the output event
  count ends the watch immediately; the notice says the watch ended, without claiming the job succeeded.
- Lines and diagnostics are bounded. The session retains at most 64 pending events, delivers up
  to four per batch, and reports omitted older events if a busy model cannot keep up.
- Keep Pi open. Watches are in memory and stop on shutdown, reload, or session replacement;
  they are not restored on resume. A headless `pi -p` invocation that exits after its answer is
  not a persistent monitoring service: an alarm or event wakes it only if it lands before the single
  turn settles, and the arm result says so instead of inviting the model to end its turn.

## Permissions and architecture

Starting a command requires both its `monitor` or `script` tool and `bash` to be active and allowed by the persona.
Changing to a persona that removes either permission stops the affected processes and discards queued
events. Normal Exocom pending-question gates apply to monitor calls as well.

This is command execution with the host user's access, not an OS sandbox or a read-only guarantee.
An extension that enforces command-specific policy through `tool_call` must inspect `monitor` and `script`
as well as `bash`; Pi Persona does not synthesize another extension's Bash hooks. External event
text is fenced as untrusted data before delivery, with runtime id, time and outcome outside the fence.

The pure `src/core/monitor.ts` owns limits and lifecycle. `src/monitor/process.ts` adapts a process
using the existing process-tree cleanup helper. `src/monitor/session.ts` connects bounded events
to the existing `IdleCoalescingNotifier` and `sendPersonaFollowUp` path. No separate wake broker,
public listener, durable queue, or new orchestration engine is introduced.
`src/script/session.ts` fixes the shared lifecycle to exit-only jobs; `src/tools/script.ts` owns
command validation and Pi shell resolution. `src/extension/program-observer.ts` binds both sources
to the same archive/row/control path. Synchronous launch failures retain an error outcome and cause;
they are reported by the launch call without an additional completion wake.
Archive and UI observers are passive: an observer failure cannot strand an admitted process,
prevent cancellation, or suppress its semantic event delivery. Lifecycle admission and notification
remain owned by the manager/session adapters.

Protocol-specific integrations can be ordinary adapter programs; direct WebSocket connections
and persistent services are outside this tool's current scope.

For live verification, `scripts/monitor-smoke.mjs` runs a persistent Pi RPC session and checks an
automatic model turn after a local event. It requires an explicit `LIVE_MODEL=provider/id` because
it spends provider tokens. Pass `--script` to check asynchronous script completion instead of a
monitor event, and `--thinking medium` to select the model's reasoning effort. Unit and integration
tests use deterministic clocks and local programs.
