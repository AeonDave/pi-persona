# AGENTS.md — pi-persona

A Pi coding-agent extension for **supervised multi-agent orchestration**: async workers,
live steering, cross-session collaboration, and switchable personas. Loaded by Pi via tsx/jiti —
no build step. Design contract (binding on any conflict): [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md);
the orchestration layer in depth: [`docs/STRATEGIES.md`](docs/STRATEGIES.md).
The package also exposes `src/project-instructions.ts` as an independent Pi entry for nested
workspace guidance. See [its loading and grant contract](docs/REFERENCE.md#nested-project-instructions).

## How to judge improvements

For research, analysis and changes, prefer the **simplest path to a verified user outcome**.
Define success and unacceptable errors first. Start with a direct baseline. Add a step, setting or
new abstraction only for a demonstrated need. Reuse Pi's existing behavior where it fits.
Compare quality and reliability, end-to-end time to a usable result, and total cost including
failures, retries, verification and human rework. A more expensive approach
can be the right choice if it solves the problem better or sooner within the user's constraints.
Lower spend or fewer tokens alone do not prove improvement. For comparisons, follow the
[outcome evaluation protocol](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#outcome-evaluation-protocol)
in the development checkout (`docs/EVALS.md`).

## Commands

- Use Node 26 (`.node-version`) and `npm ci` for a clean install from the lockfile.
- Typecheck (must stay clean): `npm run typecheck`  (`tsc --noEmit`, strict)
- All tests: `npm test` · unit only: `npm run test:unit`
- Settings SDK smoke (isolated profile, no provider/network requests):
  `node --import tsx scripts/settings-smoke.mjs [absolute-pi-package-entry]`.
  Omitting the argument uses the development SDK; pass an installed host entry to qualify that version.
- One file: `node --import tsx --import ./test/setup/hermetic-env.ts --test test/unit/core/frontmatter.test.ts`
  - The second `--import` is the hermeticity choke point: it strips the whole `PI_PERSONA_*`
    namespace and pins `PI_AGENT_DIR` plus the SDK's `PI_CODING_AGENT_DIR` at the same throwaway dir before any test module loads, so a
    variable exported in your shell (or by CI) cannot reconfigure the extension under the suite.
    A test that exercises a variable sets it for itself, after that has run. Drop the flag and you
    are testing your shell, not the code.
- Native search integration tests need real `rg` and `fd` binaries on `PATH`. CI prepares them with
  `node test/setup/prepare-native-tools.mjs` before offline execution; the helper uses Pi's downloader
  in an isolated directory and appends its bin path to `GITHUB_PATH` (use a temporary path file locally).
- `npm run evals` (no tools), `npm run evals -- --workflows` (matched temporary projects)
  and `npm run evals -- --challenges` (linked sources, skill choice, critical review)
  are checkout only. Offline unless `--model <provider/id>` requests billable inference.
  See `docs/EVALS.md` for scoring boundaries, paired regressions and time/cost accounting.
- Live end-to-end (REAL model calls, spends tokens): `npm run drive -- --persona <name> --model <provider/id> "<prompt>"`
  - `drive.ts` exits non-zero and prints `[persona] ...` when the requested persona is not installed.
  - Control ops: `LIVE_MODEL=<provider/id> node --import tsx scripts/control-test.mjs` (STEER/STOP)
  - Interactive wake contract (manual, spends tokens, refuses without `LIVE_MODEL`):
    `LIVE_MODEL=<provider/id> npm run smoke:wake` — RPC session, 3-leg `delegate` fan-out, asserts ONE
    wake carrying all results and no peek/timer/sleep polling before it. Run it before a release.
  - Models must be **provider-qualified**, e.g. `claude-pro-max-native/claude-opus-4-8` or `.../claude-haiku-4-5`.
- Qualify the release revision on Windows **and** Ubuntu, including cancellation during
  isolated verification. Git must support `--no-lazy-fetch` for the export comparison.
  The two documented Windows process-signal skips must run on Ubuntu. Check standalone
  Persona and, with Mind loaded, owner selection, saved worker continuity and isolation
  of the internal review worker. Keep operator acceptance separate from automated gates.
- Before a release, run `node scripts/qualify-package.mjs --host 1.12.0` on the final commit.
  A successful run prints the tested tarball and its `SHA256SUMS`. Use that exact tarball for npm
  and attach both files to the GitHub release before marking it published. The read-only
  Release assets workflow downloads and verifies the pair. If an attachment was missing, rerun
  the check after adding it.

## Conventions

- User-requested commits use **AeonDave** as both author and committer, retaining the user's configured
  email. Never add `Co-authored-by` or assistant/bot attribution; do not push unless explicitly requested.
- **Erasable-syntax-only** TS (no enums / namespaces / parameter-properties) — runs under
  strip-types, tsx, jiti, Bun. `erasableSyntaxOnly` is on; keep it that way.
- tsconfig is strict + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess` +
  `noUnusedLocals` + `noUnusedParameters`. Keep `tsc` clean before moving on.
- Imports point one way, enforced by `test/unit/dependency-direction.test.ts`: `core` uses only `core` and `node:`;
  `src/extension/` is wiring that only `extension.ts`, `bridge.ts` and `project-instructions.ts` load;
  `ui` never loads `tools`, even indirectly; nothing imports `src/extension.ts`; no runtime cycles.
  `import type` is exempt except in `core` and from `src/extension.ts`. `import { type X }` still loads
  the module. Put a shared helper in the module that owns it instead of adding an exception.
- `src/core/*` is **pure** (no Pi imports) and unit-tested. Import host packages from
  `@earendil-works/pi-*`; never bundle copies.
- npm publishes as `@aeondave/pi-persona`. Pi supplies the four `@earendil-works/pi-*` packages
  and `typebox`: keep them as `peerDependencies: "*"` with development-only copies, never runtime
  dependencies. Target the latest stable Pi only (currently 1.12.0, aligned with `MIN_PI_VERSION`,
  the four development pins and README); do not maintain historical-host compatibility branches.
  **No legacy or deferred cleanup:** remove dead code, obsolete options, superseded implementations
  and compatibility-only aliases with their replacement. Update every caller, fixture and document
  in the same change. A completed feature must not leave temporary scaffolding or cleanup debt.
  Keep a path only when it serves the current host/runtime or a demonstrated current data contract.
  Persona requires Node.js ≥ 26.0.0. This floor is intentionally newer than Pi's own.
  Keep the npm `files` allowlist explicit for docs/artwork, inspect `npm pack --dry-run`,
  and never publish drafts.
- Supply-chain controls: pin every GitHub Action to a verified full commit SHA; keep top-level
  token permissions read-only, grant write permissions only to the reporting job that needs them,
  and disable persisted checkout credentials. Dependabot proposes updates; it does not auto-merge.
  Keep the four Pi development packages in one update group so their APIs stay aligned.
  Use `.node-version` for local development and CI. Match its major and `@types/node` to
  the oldest Node version supported by Persona; upgrade them together.
  Keep security overrides scoped to the affected development dependency and version; remove them
  when upgrading Pi if the new dependency graph no longer needs them.
  Run the full dependency audit (including development dependencies), tests and typecheck after
  lockfile updates. A development override does not patch a user's installed Pi host.
- **Cross-OS**: use Pi's spawn/kill/path/temp helpers (`getPiInvocation`, `killProcessTree`), not raw
  `child_process`. Windows kill goes straight to `taskkill /F /T`; always attach an `error` listener.
- Two engines behind the `StrategyEngine` seam: **InProcessEngine** (`engine/inproc`,
  `createAgentSession`, DEFAULT) and **ChildProcessEngine** (`engine/child`, spawns `pi --mode json -p`,
  the correctness baseline + the path worktree isolation uses). Opt out with `PI_PERSONA_ENGINE=child`.
  BOTH enforce `RUN_LIMITS.timeoutMs` as an **idle window** (no events/output ⇒ abort; the inproc
  watchdog is armed for every child; a live pending ask from that child re-arms it) AND
  `PI_PERSONA_AGENT_MAX_MS` as an **opt-in hard wall-clock cap** (lifetime ceiling armed once, never
  reset — catches a busy loop the idle window never does; OFF by default (0 = unlimited) so a healthy,
  progressing child runs to completion, set `<ms>` to arm it) AND
  `PI_PERSONA_AGENT_STARTUP_MS` as a **startup deadline** (a child that makes ZERO progress — no
  completed turn / tokens / streamed output — within the window is killed as a stalled start; the
  first real progress cancels it, so a slow-but-streaming turn is never touched; default 300000,
  `0` disables). It fast-fails the "never started" case the generous idle window is too slow for —
  including a headless MCP leg waiting for startup. When an opted-in leg fails before completing
  a turn, `adapter.ts` preserves the cause and suggests how to check the server and its sign-in.
  The child engine delivers the task over **stdin** (`pi -p` prepends piped stdin) — never argv,
  which would hit Windows' ~32 KiB command-line cap on long tasks. Every delegate leg, and every
  tracked `council` run (one slot for the whole run), headless included, shares one
  `maxConcurrency` launch pool (`Semaphore` in `orchestration/parallel.ts`), so a fan-out can't open more
  concurrent sessions than that; a `flow` takes no slot, because the runs its script launches take their
  own. The run's own budget (`orchestration/run-budget.ts`) gates the legs
  INSIDE a run. It bounds one tool run: one council / `/orchestrate` / mandated run, whose legs share
  its child count, token total and concurrency (a resume starts
  fresh; `timeoutMs` stays per leg).
  Any event re-arms the idle window (a chatty tool is never killed), but stall credit follows one rule,
  `madeHeadway` (`engine/async.ts`): raw tool-output chunks earn none, so a leg whose tool streams forever
  raises only the operator-only stall card (nothing is killed, the model is not woken). The idle-timeout
  failure text names the `timeoutMs` remedy and snapshots open tool names before cancellation.
  Long watchdog windows use a monotonic deadline across timer segments. After an in-process run
  finishes, only the bounded shutdown handshake and explicit cancellation govern teardown.
  Each strategy SDK also gates every `agent()` call through that budget's semaphore, including direct
  `Promise.all` calls; `parallel` overrides cannot raise its concurrency ceiling. Token budgets
  gate admission using completed usage, so already-running legs can overshoot the threshold.
  A limit never throws and never cancels: a leg it cannot admit is that leg's own result
  (`failureKind: "limit"`, engine not called, no child used), running legs finish and are kept, and
  each strategy returns what it already paid for (a voting strategy never falls back to
  best-by-confidence over a panel a limit cut short).
  In-process cancellation and deadlines cover session construction; coaching exemptions apply
  after it finishes. A cancelled factory's late session is retired (bounded `session_shutdown`
  handshake, then dispose). Its guard hold stays until the factory settles, because Pi's loader
  cannot be cancelled, but session shutdown force-releases its own activation's holds at its deadline.
- **Cross-process broker** (`src/bus/broker/{paths,framing,messages,host,client}.ts`, on by default,
  spec B1-B7; `PI_PERSONA_BROKER=off` restores pre-broker spawn): session-scoped (POSIX socket in a
  private 0700 directory under the OS temp dir / Windows named pipe under the session id),
  supervisor-hosted, lazily started on the FIRST actual
  child-engine build (a `PI_PERSONA_ENGINE=child` run, any `isolation: worktree` leg, or an
  `mcp: true` leg — those ALWAYS use the child engine). It is a RELAY into the local `InProcessBus`:
  a connected child is indistinguishable from an in-process one, so the supervisor side (intercom,
  idle notifier, f9, peek) is unchanged BY CONSTRUCTION. It gives child-process runs
  `contact_supervisor`/`contact_peer` AND **steer** (closing the child-engine steer gap —
  `intercom steer`/f9 `s` work on both engines; a child's steer is follow-up-queued, not mid-turn
  injection). Registration needs the supervisor-minted one-shot token in the spawn env
  (`PI_PERSONA_BUS_TOKEN`); the host, not the child, decides label, peer group and peer opt-in and
  enforces recipient scope, message size (8,000 chars) and client frame size (64 KiB). The bridge removes
  the token from the child's environment once read, so its tool subprocesses never inherit it; it stops
  another local process claiming a handle, not a hostile worker. A POSIX socket path over 103 bytes fails
  the start closed.
  Off ⇒ `deps.broker` is never built, the host never starts, and the child spawns
  byte-identical to pre-broker pi-persona (no `PI_PERSONA_BUS`/`PI_PERSONA_BUS_TOKEN`) — see
  [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#the-comm-plane-in-practice).
- **Provider fallback**: `buildEngine` wraps the engine in `withModelFallback` (`engine/fallback.ts`).
  A provider-qualified `spec.model` is an explicit provider/billing pin and is strict by default:
  a failed `openai/...` leg never silently moves to OpenCode, and a failed
  `claude-pro-max-native/...` leg never silently moves to a metered third-party route. Unpinned/default
  selections may retry the SAME model id only through the data-driven, family-compatible provider
  policy (OpenAI-family → OpenAI providers; Claude-family → the native Claude provider). A caller may
  explicitly opt a pinned run into cross-provider recovery. Only `failureKind === "provider"` reroutes;
  abort/timeout/contract/unknown/agent are terminal.
  Strategy/council runs disable that provider search and use SDK-level main-only recovery:
  `provider`/`unknown-model` may retry ONCE on the current supervisor model, including a saved or
  inline-pinned choice (explicit user-authorized exception). Never borrow a peer model, never restart
  a stopped/timed-out/contract-failed leg, and charge each attempt to child/token limits and usage.
  Ordinary delegate pins remain strict. Recovery must remain visible in metadata/UI and MAGI rulings.
  Engines classify the cause on the `AgentResult` (`failureKind` + resolved `modelUsed`); keep those
  set when you touch `inproc.ts`/`adapter.ts` or the fallback silently stops working.
- **Attempt telemetry**: publish one `agent.attempt` per engine call, below whatever sums it.
  Delegates and Mind pass `onAttempt` to `buildEngine` (`engine/attempts.ts`, installed under the
  fallback); strategies use the SDK's `onAgentAttempt`, because only the SDK knows the member. Never
  publish from `onAgentStatus`, an aggregate or a settled run. Create the recorder at launch
  (`telemetry/attempts.ts`): it stays bound to the session that pays. See [`docs/TELEMETRY.md`](docs/TELEMETRY.md).
- **Fork-bomb guard**: children run with env `PI_PERSONA_DISABLE=1` so pi-persona self-disables inside
  them. NEVER pass `noExtensions` (it blocks the pi-claude auth provider). The guard is **ref-counted**
  in `inproc.ts` — keep it concurrency-safe (parallel strategies build several sessions at once). Both
  engines also export `PI_PERSONA_LEG=1` for a delegated leg — a **dedicated** marker (unlike the
  user-settable `PI_PERSONA_DISABLE`) so a companion extension can tell a real leg from a disabled
  supervisor; set it in lockstep with the disable guard (in-process guard + child `spawn` env).
  Session shutdown force-releases its own activation's holds at its deadline (`settleLegGuard`) and
  restores the environment once no hold of any activation remains; a dropped hold's late release is a
  no-op. Extensions a forced loader loads afterwards see no leg markers and never bind to a session.
- Native OS/search tools are Pi-owned: `src/engine/native-tools.ts` activates existing host
  `grep`/`find`/`ls` and Windows `powershell` defaults without replacing implementations. Pi's
  allowlists/exclusions and explicit `defaultTools` remain authoritative; in-process legs add native
  names only for an absent grant. Pi may fetch `rg`/`fd` on first use when absent.
- `code_outline` is one bounded, lazily loaded WASM AST backend, not per-language tools. `src/tools/code-outline-parser.ts` owns package-entry resource resolution, grammar loading and parser/tree disposal; `src/core/code-outline.ts` is a pure AST extractor and has no filesystem or runtime parser imports. It supports JS/JSX, TS/TSX, Python, Go, Rust, C-family and C# source; C-family uses the C++ grammar and is not strict-C/compiler validation. Syntax errors and unsupported extensions fail closed; no type-checking, compilation, .NET decompilation, source cache or project index.
- `viz` blocks (charts, arrays, bit layouts) are drawn by one Markdown transformer, never by a tool. `src/core/viz/`
  parses and computes, `src/ui/viz/` draws, `src/image/plot-raster.ts` supplies native lines. Pi already draws
  tables, LaTeX and Mermaid: do not duplicate them. Refuse a block that could show wrong numbers. Every row
  must fit the width. `src/core/viz/guide.ts` rides in every interactive request: keep it near 250 tokens and
  check a change with real models, on questions that never ask for a drawing and on some that need none. `src/core/terminal-glyphs.ts` alone decides what a terminal can show.
  See [architecture](docs/ARCHITECTURE.md) and [the format](docs/REFERENCE.md#charts-and-data-structures).
- `show_image` is a supervisor-only, call-time-gated display tool. `src/image/local-image.ts` bounds local file reads and normalizes through Pi's converter; `src/image/png.ts` must retain the Node zlib output bound before pngjs decoding. Preview pixels belong to the terminal renderer, not model-facing tool content; use `read` for model image analysis. Formats are local PNG/JPEG/GIF/WebP, first frame only, with strict input/pixel/frame limits; see `docs/REFERENCE.md#terminal-image-preview`.
- Three disjoint comm planes: **EngineEvent** (runtime) / **Bus Msg** (semantic, `src/bus`) /
  **ProgressView** (derived UI, never a source of truth). Capabilities are enforced at call time via
  one `EffectiveCapabilities`, never prompt-only. Per-run pinning: `contract@hash` is frozen at start.
  Same principle for retries: async failures are ALWAYS reported to the supervisor (never suppressed);
  blind retry loops are stopped by the runtime `DelegationLedger` (an identical agent+model+task
  delegation that failed twice is vetoed before it spawns).
- Dynamic sub-agents: `delegate` shapes an on-the-fly specialist with `role` (extra system prompt,
  appended to the agent's own) + selected `skills` (loaded into the native worker skills section;
  missing or model-disabled names fail closed). Match descriptions and exclusions to the
  worker's deliverable, project and version; don't substitute a similar name. A search hit,
  loaded instructions and correct application are separate evidence. Skills do not grant tools; runtime capabilities stay
  the gate. Empty/omitted selections preserve Pi's native catalog.
  `delegate` has NO `sync`/`async` parameter and `intercom` has NO `wait`: interactive sessions
  (`ctx.hasUI`, TUI and RPC) ALWAYS run `delegate` in the background (each result an idle-gated
  completion follow-up; a `tasks` fan-out is ONE follow-up when its last member settles), headless
  `pi -p` ALWAYS blocks and returns results inline (nothing drains a follow-up after the single turn).
  A continuing tool loop may get one metadata-only readiness hint per settled run after its batch
  finishes (`extension/completion-delivery.ts`). It never requests continuation or consumes a
  report. Explicit collection before dependent work is not polling; keep idle fallback intact.
  A finished child wakes the supervisor by itself, so any in-turn wait (a sleep, a peek loop, a
  `timer`/`monitor` used as a wait) blocks the wake it waits for. The prompt layer says to end the
  turn; the call-time guards (`PollGuard` on repeated `peek`/`result`, the long-`sleep` block) live
  under `config.nudge` (`PI_PERSONA_NUDGE=off`). `council` and `flow` follow the same rule through
  `tools/background-run.ts` (`createBackgroundRuns`): interactive, ONE tracker run rooted at
  `async:<runId>` (receipt now, one completion follow-up); headless, the same run joined inline. A
  persona's `council:` defaults resolve exactly as before when the call omits strategy/roster/params; the
  mandated `orchestration:` path stays pre-turn and inline, and `/orchestrate` and that path
  register their own abort under their root row (`visibleRoot`). Every `session_shutdown` (reload included) stops everything: it cancels timers, monitors
  and scripts, aborts every run, waits up to one 12 s deadline for workers to settle with their own
  results, then force-settles stragglers and closes the broker. A crash skips it: `endTreeWithPi` ends
  spawned trees, and the next start closes the old telemetry and names what is gone. Stop-all,
  operator-result hand-off, run ids, restore honesty and retention are in
  [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#supervision--the-waiting-model).
  Routine async status is opt-in (`checkInEveryMs=0` by default); ordinary progress stays in live rows/F9.
  Each newly detected stall and genuine progress resume after a reported stall is a durable,
  expandable operator-only entry. Episode entries replace coincident routine cards and restart their
  cadence; none wake the model. Completions, asks, and unread bus messages keep their
  existing actionable paths.
  Message ids and run ids are separate: `intercom message { messageId }` retrieves retained bus
  text, or a message still pending in the supervisor's inbox without draining it, and
  `intercom result { to: runId }` retrieves a settled run. There is no explicit drain: children's
  messages arrive through the delivery paths, and every automatic drain retains bounded history
  (256 messages / 256,000 body characters). A burst of blocking asks ships in whole content-sized
  batches (`completionBatchSize`, shared with the Exocom inbound batch); only one ask larger than
  the bound is truncated, and `message { messageId }` reads it whole. Ask settlement clears
  unread and buffered prompts; broker errors/cancellation remain correlated to the original request.
- **Flow** (`src/tools/flow.ts`, `src/flow/{sandbox,scope}.ts`): the model writes a JavaScript script and
  `flow` runs it as ONE tracked background run (receipt now, one completion; headless joins inline). It is
  for work whose later steps depend on earlier results, or when the user asks for one; it never replaces
  `delegate` for one worker or one plain batch, and the tool description says so. The script runs in a
  QuickJS WebAssembly VM (`quickjs-wasi`, loaded on first use): no Node APIs, modules, network or timers,
  64 MiB, 2 s of computation between awaits, 64 KiB of source, 1 MiB of result, JSON only across the boundary. Never run a
  script with `node:vm` or in-process: that would let a persona without `bash` run code.
  `tools.<name>(args)` forwards to Pi's `ctx.executeTool`, so a call a script makes passes the validation,
  `tool_call`/`tool_result` hooks and permission checks of a call the model makes; never add a second
  admission path. `flow` is `model-only`, so a script cannot start a flow. `FLOW_MAX_CALLS`
  (256 tool calls) ends a runaway loop, and the runs a script starts draw on one run budget
  (`FlowScope.budget`, the `RUN_LIMITS` of any tool run: one count per `delegate` task or `council`,
  tokens charged when a run it waited for settles). A launch past it is refused as that call's result
  (`admitFlowRuns`, all of a call's runs or none), never thrown and never a stop: running workers finish
  and the script returns what it has. A failed or blocked tool is a value for the script; a script
  error, the ceiling, a stop or a stale session ends the flow and stops what it left running.
  `delegate` and `council` called by a script are JOINED: `flowOf(callId)` (`flow/scope.ts`) makes them
  wait through the existing `runs.settle` and return the worker's own text in the nested result's
  `details` (`flowResults`), never the fenced report. A call is the script's only when it runs in the
  flow's `AsyncLocalStorage` scope AND its id starts with the flow call's id; never use one test alone
  (nested ids restart at every `agent_end`; the scope also covers a timer a script armed, which can wake
  the supervisor inside it). A tool's `execute` receives no `parentToolCallId`, and Pi documents the
  `<calling id>/<n>` format, so the id prefix is the only test available there; hooks, which do receive
  `parentToolCallId`, keep using it. A joined worker is an ordinary tracked run under
  the flow's row, still a background leg in an interactive session, and saves no conversation for
  continuation. The flow's root takes no launch slot, is not classed as a writer and has no usage of its own.
  A nested result is not stored, and Pi folds its usage into the calling result only while that call is
  open, so a script's call bills nothing (`runs.settle`, `intercom result`): a headless flow's own result
  carries its workers' usage (`details.settledRuns`); interactively it stays uncollected child spend in
  `persona-cost`, like any background leg.
  A script is not a turn, so the guards of the supervisor's turn leave its calls alone: an Exocom ask
  that arrives mid-flow holds the model's own calls, not the script's (an unreadable ledger still fails
  mutation closed for both); a script's `intercom peek`/`result`
  skip `PollGuard` and carry no persistence note; turn-boundary telemetry leaves a running script's open
  calls to their own results (`inRunningFlow`). Each call is checked against the persona active when it runs.
  The script's return value is untrusted: fenced and bounded like any completion. There is no approval
  primitive, journal, resume or saved script; a decision for the operator goes between two flows.
  Calling `ctx.executeTool` after the launching call returned is not promised by Pi's documentation:
  `test/integration/flow-script-sdk.test.ts` is the guard at every host upgrade.
- **Worktree verification**: optional `AgentRunSpec.verification` / `delegate.verification` runs
  a bounded foreground shell command in the exact isolated checkout before artifact export.
  `core/worktree-verification.ts` owns the spec; `engine/worktree-verification.ts` reuses the
  monitor process lifecycle and Pi shell resolution. Supervisor and effective worker bash grants
  must permit it before launch and before execution. Inherited Bash must be available with and
  without project trust. Require an actual input patch and at least one intact file patch at export.
  Keep both patch hashes with the Git base; a changed export needs a fresh check. Never substitute
  a worker's text diff under verification. Keep the command status separate from the derived
  exportStatus on every delivery and history path. /agents freshness compares an intact receipt
  with the current trusted Git root, never the recorded command or directory. Snapshot the validated command/deadline;
  worker prose cannot supply runtime evidence. Preserve `AgentResult.verification` in terminal
  metadata independently of body truncation. Nonzero checks retain exported work; uncertain
  termination/directory state retains without export; so does a command that exits while a background
  process still holds its output (status `error`). No automatic retry, background services or
  extra archive. Successful continuation inherits the command. Command-specific host policy
  inspects the delegate field; this is not a separate native bash tool call.
- **Worker continuation**: a successful saved delegate can be continued with
  `delegate { resume: <latestRunId>, task, brief? }`; `intercom conversations` lists the current
  branch's availability and `intercom forget { to: <latestRunId> }` explicitly deletes its saved
  transcript and retained worktree, including unapplied changes, while leaving archived reports.
  The worker keeps its alias, exact provider/model and original configuration; current permissions,
  briefs, limits, async rules and configuration/skill/tool fingerprints are rechecked before use.
  Failed or cancelled turns cannot be resumed. Persistence is parent-session/branch scoped: native
  worker JSONL admission/settlement limits are 8 MiB per file, 64 MiB total, 64 lineages and seven
  days of availability. A running writer can cross a byte limit before settlement; do not claim a
  rejected transcript was saved for continuation.
  Saved unexpired conversations are never evicted. Only ordinary first turns marked `cached: true`
  are temporary: rotate them oldest-first under quota pressure after checking locks and digests.
  Explicit `retain: true`, successful resumes, worktree delegates and unmarked records are protected.
  Ordinary cache misses at quota run without continuation or transcript quota noise. Report and
  requested continuation warnings are independent, read-only preflight advice, never reservations
  or reasons to deny work. Terminal reports use a rolling retrieval window (128 entries / 8 MiB),
  not a lifetime append quota. Preserve native history for spend and run-id recovery. Reports go
  with the parent file; never rewrite it or delete worker transcripts to rotate reports. Admission first reclaims transcripts that can never be resumed (stopped,
  timed-out, failed or aborted attempts, crash leftovers whose lease owner is dead) and expired
  lineages without a retained worktree; an unindexed transcript goes only when the session file on
  disk does not mention its key. Stopped or timed-out in-process workers run the bounded shutdown
  handshake (one cancelled during session creation waits for its factory within the same bound), so
  their lease releases once quiescence is proven.
  Session-start and daily maintenance (`conversations/maintenance.ts`) checks this owner,
  siblings and other profile workspace directories under `sessions/`. Never edit a native parent
  or delete a worktree. An owner directory also holds the run-ordinal watermark: prune it only when
  every possible parent beside it was identified and none owns it, everything in it is seven days
  quiet, and no lease or existing checkout needs it. The same pass removes day-old child prompts,
  unopened handoff drafts and empty worktree directories, and Exocom scopes unused for seven days.
  `/doctor` lists isolated checkouts still on disk.
  One lease protects each transcript until the engine proves the writer quiescent. A successful
  worktree delegate retains the exact verified worktree and pinned base for follow-up; strategies
  keep their existing cleanup. Never substitute a missing worktree with the supervisor's cwd.
- `/target` is opt-in and supervisor-only. Keep the continuation decision in `core/target.ts` and
  the Pi boundary in `extension/target.ts`. Preserve the operator input path, all current grants,
  and priority for pending worker reports, asks and other wakes. Only a solitary model-only
  `target_continue` with fresh evidence can request an extra. Never parse answer text, run a shell
  from the boundary, auto-resume after reload or treat a check as proof of the objective. Confirm
  outcomes at settlement. See [Target mode](docs/ARCHITECTURE.md#target-mode-and-settlement).
- `/handoff [goal]` is an explicit terminal command, separate from compaction and Mind.
  Use Pi's edited projection and source-session usage accounting. With no goal, preserve decisions,
  evidence and unfinished work across phases, not just the latest task. Review uses Pi's editor;
  its copy action takes the entire current draft without submitting. Never copy a raw branch,
  switch with active work, or submit a local draft automatically. Keep the current persona, provider,
  model and effort on local handoff only, not ordinary `/new` or `/resume`. A goal can request one
  independent external Pi, leaving the source open. Review the draft and destination; submission
  requires an explicit operator choice. Keep prompts out of argv. Reuse an active Exocom group
  only when requested.
  See [explicit session handoff](docs/ARCHITECTURE.md#explicit-session-handoff).
- Native Pi compaction arms a request-local supervisor snapshot of bounded run status/receipt
  metadata and pending ask IDs (`core/supervisor-continuity.ts`, `extension/supervisor-continuity.ts`).
  It adds no history entry, card or wake, and stays until the first successful response on that branch.
  This does not enable the separately host-qualification-blocked idle-compaction scheduler.
- **Supervisor prompt = Pi sections** (`extension/supervisor-prompt.ts` assembles, `core/supervisor-prompt.ts`
  orders and writes). `before_agent_start` writes `persona` and `persona_*` sections and puts a
  `replace` body in `customPrompt`. Pi composes these options with later sections such as `codemode`
  and `mcp_servers`. Returning `systemPrompt` forces a replacement and can invalidate the cached
  prefix. Persona returns one only to append its sections to a prompt an earlier extension already
  forced. An unchanged section adds no transcript patch. Models that accept mid-conversation
  system messages can reuse the earlier prefix if the provider cache allows it. Keep each section
  stable until its source changes. The precise clock and mandated ruling arrive as messages; the
  session start is the only clock fact in a section, the coarse age rides the clock message, and a
  ticking value never enters a section. A deferred request's replay carries its own ruling. See [the supervisor prompt](docs/ARCHITECTURE.md#the-supervisor-prompt--pi-sections-never-a-replacement).
- **Sub-agent output is untrusted** — wrap it with `fenceUntrusted` (in `extension.ts`) before it
  reaches the supervisor as a follow-up or tool result (prompt-injection defense).
- **Delegation nudges** (`core/nudge.ts`, on by default): a `tool_result` hook watches the supervisor's
  OWN tool stream and, when a delegating persona grinds heavy work by hand (output burn since the
  last `delegate`/`council`/`flow` crosses a threshold),
  APPENDS a compact labelled checkpoint to that command's result for the model AND emits the same
  checkpoint as a durable, expandable `pi-persona-nudge` TUI-only entry for the operator. It is never
  hidden/context-only: tool renderers may suppress their own `content`, but cannot suppress the
  separate card. This is runtime reinforcement in recent context, where a top-of-prompt persona
  directive has decayed. Catalog discovery is setup, not hands-on execution; keep that
  distinction at the outer tool boundary. Only exempt a native codemode result when Pi's
  explicit parent IDs and completed call list agree on successful setup-only calls.
  Never infer this from script text or IDs. Pure state machine (`DelegationNudge`); gated to
  personas holding the `delegate` tool. A routine hand-off reminder also needs a reachable target and a
  persona that does not prefer direct work. Sub-agents run in separate sessions so the hook only sees the
  supervisor. Its counterweight is **`PersistenceNudge`** — a leg that comes back `[BLOCKED]`/`FLAG:
  UNKNOWN` gets a "don't bank it yet" reminder on each of its three delivery paths (the inline
  `delegate`/`council`/`flow` result — headless only; the background completion
  via `engine/async.ts`'s `renderCompletion`; and an explicit `intercom result` of a done run), but
  they do not scan the same text: `observe` scans the whole sync tool result (every leg's body,
  failures included; a headless `delegate` returns it unclipped), while `renderCompletion` scans only `status: "done"`
  runs. A background leg that FAILED while emitting `[BLOCKED]` therefore gets the failure block but no
  persistence note — deliberate (see the `renderCompletion` doc comment), not a bug to "fix" silently.
  Nested reports from codemode's `ctx.executeTool` retain bounded provenance through Pi's explicit
  `parentToolCallId`; never infer nesting from the call-id string. Only an outer result that relays
  the surrender marker gets the note/card. Nested programmatic data is never patched with a reminder,
  and discarded reports never generate an invisible one. Relay state clears at turn/session settlement.
  `config.nudge` (`PI_PERSONA_NUDGE=off`) silences all of it: the `tool_result` hook (the by-hand
  reminder and the sync-result persistence one) and the `renderCompletion` / `intercom result` paths,
  which take their `scan` through the same gate — so a collected report carries no note either.
  Its standing counterpart is the **delegation brief** (`core/brief.ts`): `before_agent_start` writes
  a live, capability-filtered roster (agents and teams, with descriptions) + a hand-off default (with one decision-class → method line and one clause on when a `flow` earns its place, checked against the
  registry) into the `persona_delegation` prompt section every run — discovery that survives context burn.
  With no eligible worker (empty catalog or no permitted target), `prepareLoadout` omits
  `delegate`/`council` declarations and `flow`'s worker lines. This is presentation, not a gate.
  For comparable outcomes and stop conditions see the
  [supervision study](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#supervisor-outcome-review--2026-12-28).
- **Sibling peer comm**: a strategy can opt a run into direct sibling messaging
  (`AgentRunSpec.peers` — the `debate` strategy does). The child gets a `contact_peer` tool
  (`bus/peers.ts`): `list`/`send`, ONE-WAY only (blocking stays supervisor-only, so peers can
  never deadlock), peer list scoped per engine instance (never the whole bus), send budget 20,
  message body limit 8,000 characters (oversized sends do not consume the budget).
  Delivery: the in-process engine's bridge steers incoming bus messages into the child session,
  fenced with the sender attributed OUTSIDE the fence — the same bridge delivers the supervisor's
  `intercom send` (previously a dead letter). Gated by `EffectiveCapabilities.canUseBus` (OFF iff
  the persona explicitly denies `intercom`). Child-process legs use the broker's engine-scoped
  peer roster; `contact_peer` is installed only when that run opts in and the bus is allowed.
  Granted communication tools join a nonempty child tool allowlist; explicit empty lists and
  tool exclusions still win. In-process supervisor contact additionally requires `coaching`;
  broker-connected children expose it when the bus is allowed.
  Design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#the-comm-plane-in-practice) + [`docs/STRATEGIES.md`](docs/STRATEGIES.md).
  On the peer plane: `debate` and `pair` always; `map`/`synthesize` opt-in via `params.peers`.
  `magi`/`judge`/`fanout` stay peer-less BY DESIGN — independence is their bias guard
  (uncorrelated errors; an anonymised ballot cannot survive members who talked) — do not "fix"
  this. `compete` runs its competitors with `isolation: worktree` (REQUIRES a clean git repo; missing
  repo/dirty checkout/worktree failure fails closed and never falls back to the real tree) and returns
  the winning diff for the SUPERVISOR to apply. Worktrees are removed after successful final-state
  export. Failed export or an exception after worker execution begins retains the worktree, with
  its recovery path and pinned starting commit in the result. Keep recovery metadata out of blind
  ballots and preserve it in `compete` results even when another candidate wins. Recovery never
  applies changes automatically; ignored outputs and net-zero commit history are not artifacts.
- **Exocom** (`src/exocom/*`, `src/tools/exocom*.ts`; opt-in `PI_PERSONA_EXOCOM=1` / `--exocom`;
  see [the collaboration guide](docs/COLLABORATION.md)): a flat external plane between independent,
  top-level Pi sessions, separate from one supervisor's internal workers. Bare `--exocom` selects the
  current workspace; exact `--exocom=Ab0T` joins that existing scope from another cwd through a
  persistent, case-sensitive four-character Base62 alias. The scope selects registry, transport,
  ledger and artifacts; each member still advertises its actual home workspace. The code is a
  same-host/same-agent-dir join reference, not authentication. A failed send evicts a peer's registry
  entry (its ledger lease) only when its process is gone; only ask, answer and targeted-offer frames
  cross the wire, every other semantic fact is ledger-only.
  `EXOCOM_TOOL_NAMES` contains 13 call-time-gated tools: `exocom_list`, `exocom_send`, `exocom_name`,
  `exocom_claim`, `exocom_ask`, `exocom_answer`, `exocom_wait`, `exocom_release`,
  `exocom_progress`, `exocom_status`, `exocom_task`, `exocom_publish`, and
  `exocom_profile`. `exocom_answer` is the only ask closer: `ok: false` declines, with the reason in
  `evidence`, on the same `answer` frame. A joined foreign-workspace peer cannot use `exocom_claim`; write-set task create
  and pickup also require local scope and callable claim permission. Ledger paths are advisory
  coordination, never filesystem authorization.
  `exocom_task create` declares a voluntary task but does not start work or reserve files. The
  immutable `task_id` is the creation frame's `msg_id`; carry it with `work_key` for take, progress,
  finish, offer and publish so a reused work key cannot select another generation. Write-set pickup
  and its claim are one locked ledger transaction; read-only tasks may be taken from a foreign scope.
  An optional `exocom_task` offer expires in at most 24 hours (one hour by default) and creates no answer
  obligation. Use `exocom_ask` for an explicit blocking question. `exocom_publish` shares a bounded,
  explicitly written excerpt, not another session's terminal-result archive. Peer prose is fenced and
  attributed using the registry identity.
  Tasks, offers and evidence are each capped at 64 records and 128 KiB aggregate. Terminal or stale
  task facts and expired offers are retained for up to one hour; evidence is retained for up to one
  hour. `exocom_profile` reports self-described capabilities (up to 8 tags, 48 characters each) and
  optional `available`/`busy`/`away` status; absent status is unknown, and profiles confer no access.
  During a pending ask, only settlement, `exocom_name`, status, explicit collaboration reads and
  read-only filesystem tools remain available: profile `get` is allowed, but `set` and `clear` are not.
  The gate holds the model's own calls; a nested call (a flow already running) continues, like a running worker.
  Naming remains metadata and does not answer the ask. Joining requires `canUseBus` plus a
  callable `exocom_answer` and is rechecked on persona changes.
  Accepted postcards pending at `/reload` use a bounded, one-use native session entry
  (`exocom/reload.ts`), bound to the same session, branch, scope and agent directory for five minutes.
  Keep authenticated reply routes, hop counts and pending-message deduplication across that handoff.
  Admission and delivery stop before teardown starts; restart/crash recovery is not promised.
  Design: [architecture](docs/ARCHITECTURE.md#exocom--the-external-plane) and
  [collaboration guide](docs/COLLABORATION.md).

## Testing

- Offline SDK harnesses must await `session_shutdown` before SDK `dispose()` and temporary-profile
  deletion. `dispose()` disconnects SDK listeners; it does not join extension-owned writers.
- TDD: write the failing test first for `core/*` and any behavior change; watch it fail, then fix.
- Done = `npm run typecheck` clean **and** full suite green. The suite has **two** intentional skips,
  both Windows-only — the runner reports `skipped 2` on Windows and `skipped 0` elsewhere (see
  Accepted diagnostics).
- When touching engines / strategies / the comm plane, also verify with a live `scripts/drive.ts`
  run (concurrency, steer, worktree, and contact_supervisor are not fully provable from unit tests).

## Project structure

- Session identity: `src/core/session-identity.ts` defines validated names and session-bound
  persistence; `src/extension/identity.ts` registers optional standalone `agent_name` and requests
  a handle only for an unnamed Exocom session.
  Exocom uses that same state. A delegate's optional `AgentRunSpec.name` is leader-assigned
  display identity, propagated to both engines without changing routing ids.
  Async launch/control cards use that alias, with persisted tool-result snapshots for history.
  Keep run IDs for routing/diagnostics, not primary display identity; disambiguate duplicate aliases.
  The bus snapshots the registered alias on each envelope, including broker workers. Intercom/Exocom
  compact messages share `ui/communication-card.ts`; expanded content remains the canonical delivered
  source. Model metadata belongs in launch details/F9 and expanded communication diagnostics.
  Completion, check-in, stall and recovery titles name their event (`settled`, `check-in`, `stalled`,
  `resumed`) with the counts once; the expand hint rides on the title row when the whole title and
  hint fit, otherwise it takes the last row. Keep these projections
  in `ui/session-cards.ts`, with the shared frame and native tool expansion/click handling. Custom
  message/entry consumers opt into shared primary-click expansion with `CardFrameContext.expansionKey`
  (stable envelope object); native tool consumers omit it. The frame keeps only weakly keyed booleans.
  Launch requests share `ui/launch-request.ts`; hidden task text must always expose an expansion hint.
  Steering cards preview the accepted message and expose all of it with Pi's expand-key binding.
  Runtime metadata guidance belongs in the stable supervisor system prompt, not a new user-like
  acknowledgement message. Keep initial setup/actionable asks working, preserve user-visible history,
  and never re-inject a chosen identity. Progress `tokens` is cumulative input/output usage, not live
  context occupancy; the model-facing digest and expanded cards say so explicitly, while compact rows
  use the agent widget's `tok` unit.

- Every window shares `ui/inspector-frame.ts` (companion F10 through
  `pi-persona:inspector-frame:v1`, whose `viewportRows`/`layout`/`render` must not change): one
  geometry/painter contract, theme `border` role, 90% host width and bounded height with margins.
  F9, the model picker (overlay, both open sites) and `/persona-settings` (editor slot, centred with
  the overlay's columns) also share `ui/window-chrome.ts`: accent title, dim rules, titled input
  fields, key legends packed between entries with labels from the live keybindings, and
  `composeWindow`'s shedding order for short hosts. A new window uses both; never a private border.
  Keep content budgets and page movement tied to actual
  visible rows, including height-only resize; do not reintroduce independent frame implementations.
  Steering uses native Pi Input with focus limited to composition; directed-target guards still apply.
  Worker chats use `core/worker-chat.ts` snapshots owned by each engine's `StreamState`, projected
  through progress into the tree; never put them in model-facing results or telemetry. The view is
  bounded to 128 blocks / 96,000 text characters, with explicit trimming. Live chat covers the
  current run. F9's recent group also lists saved delegates on the active branch. Read a selected
  transcript under its lineage lock, check grants and digest, and reuse the same projection across
  its saved turns. F9 never opens a worker session to read history. `ui/worker-chat.ts`
  and `ui/chat-viewport.ts` own cached block rendering, search and anchored reading; rendering
  never reads files or executes child tool renderers. `/agents send` reuses exact live steering
  handles; display IDs and aliases are not reconstructed into routing addresses, and unavailable
  workers are never implicitly resumed.

- Session clock and event wakes: `timer now` refreshes the run-start clock snapshot; timer alarms
  require an explicit timezone for absolute times. `monitor` runs bounded event-producing programs
  (stdout lines wake the model); `script` runs exit-only jobs. Each needs its own permission and `bash`. Pure lifecycle is in
  `src/core/monitor.ts`, process/delivery adapters in `src/monitor/`; use the existing idle notifier
  and process-tree cleanup. Session-scoped, no restoration on restart. A job, script or output monitor
  settles at process exit plus a bounded output drain (`MONITOR_EXIT_DRAIN_MS`, 250 ms), never the pipe
  close; a surviving background process is left running. See [`docs/MONITORS.md`](docs/MONITORS.md).
  Armed timers and active monitors also show as agent-tree rows (`monitor:<id>` / `timer:<id>`, never
  agents): `src/ui/wake-rows.ts` is the pure projection, fed by the core seams `TimerScheduler`
  `onArmed`/`onCancelled`, `MonitorManager` `onArmed`/`onRemoved` and `createMonitorSession`'s `observe`
  option (a terminal event is observed before the permission gate). A countdown replaces the stall clock; `x`
  cancels one via the stop registry; `X`, the agent count and telemetry exclude them. The one
  `persona-background` status counts them per kind beside in-flight agents (`ui/agent-tree.ts`;
  contract with `persona-cost` in `docs/ARCHITECTURE.md#companion-status-keys`).
  `script` runs asynchronous exit-only jobs using the same process lifecycle, with a separate
  session, ID namespace and `pi-persona-script-log` archive. It accepts executable/args or inline
  Pi shell source; both script and bash permissions are required. `resource-groups.ts` adds
  collapsible Timers/Monitors/Scripts presentation groups, shared by the above-editor widget and
  F9. These synthetic groups never enter the runtime tree or telemetry. Exocom is a read-only
  peer section in F9 via its presence snapshot/subscription, with no worker controls.

- Loaded companions: `core/companion.ts` defines the public local presence, live memory-owner and
  activity contracts; `extension/companion.ts` and `engine/memory-owner.ts` bind them to the current native owner.
  Mind requires a compatible loaded partner, never a settings-file inference. Actual selection is
  authoritative with persistence off; both engines freeze it for delegated legs (private per-child
  factory in-process, spawn-local environment for child processes). `ui/activity-rows.ts` projects
  bounded local Mind work without agent counts, controls, wakes, model usage or agent telemetry.
  Mind's automatic consolidation uses no model and no worker; only its explicit review (`/mind optimize`)
  and knowledge review use `pi-persona:mind-worker:v1`:
  one real tracked Mind worker, with the current session model/effort, no tools/fallback/bus, no memory
  owner (a loaded Mind stays inactive inside it and adds nothing to its prompt), normal shared
  concurrency and F9 controls, a 180s deadline, and a terminal archive. Memory/delegate/target
  permissions still apply. Its completion belongs to Mind; it never wakes the supervisor. See the
  companion architecture contract.
  These cooperative contracts are not authentication; see the loaded-companion section
  in `docs/ARCHITECTURE.md`.

- `src/core/` — pure kernel: frontmatter, permissions, contract (+`parseContract`), config, discovery, fence (`fenceUntrusted`), brief (`buildDelegationBrief` — the per-turn roster + standing hand-off default; `buildExocomBrief` — the per-turn exocom peer roster, the peer-vs-sub-agent split, and the relevance bound on a peer exchange), `code-outline.ts` (AST-only declaration extraction from an already-parsed tree), timer (`TimerScheduler` — the alarm engine behind the `timer` tool), session-runs (pure restore-notice helper: what a reload/resume lost + the run-id counter), types.
- `src/engine/` — `child.ts`, `inproc.ts` (default), `adapter.ts`, `async.ts` (async tracker/peek), `fallback.ts` (provider reroute), `attempts.ts` (per-call observer), `worktree.ts` (git-worktree isolation), `stream.ts` (event→state).
- `src/orchestration/` — `sdk.ts` (`agent`/`parallel`/`reduce`), `strategy.ts` (registry), `strategies/*.ts`, `voting.ts`, `roster.ts` (teams + `rosterSpec`: a roster member is a bare name OR an inline `{ agent, role, model, skills }` that specialises one agent — every strategy runs members through `rosterSpec`).
- `src/bus/` — `inproc.ts` (handle-based bus: send/ask/reply/onMessage), `contact.ts` (child `contact_supervisor` tool), `peers.ts` (child `contact_peer` sibling tool — one-way, engine-scoped), `broker/` (cross-process relay, on by default: `paths.ts`/`framing.ts`/`messages.ts` pure, `host.ts`/`client.ts` over `node:net`; `PI_PERSONA_BROKER=off` restores pre-broker spawn). `src/bridge.ts` — the child-mode-only wiring loaded when `PI_PERSONA_BUS` is set.
- `src/persona/` — `persona.ts` (parse + `expandCouncilPreset`), `controller.ts`, `gating.ts`, `orchestrate.ts`, `config-store.ts` (pure model helpers), `settings-store.ts` (sole persistent settings owner).
- `src/tools/` — `delegate.ts`, `intercom.ts`, `exocom.ts`, `code-outline.ts` (bounded source adapter) + `code-outline-parser.ts` (lazy WASM resource loader), `background-run.ts` (tracked background council/flow runs: `launch`/`settle`, `TrackedRun`). `src/ui/` — agent-tree/overlay, model-picker, `presentation.ts` (the collapsed-card compaction/sanitization helpers), `wake-rows.ts` (the monitor/timer → tree-row projection), `usage.ts`. `src/extension.ts` — the orchestration ExtensionFactory (wires tools/commands/hooks/engines).
- Bundled data-driven assets (discovery precedence builtin < user `~/.pi/agent/persona` < project `.pi/`):
  `personas/*.md`, `agents/*.md` (personas+agents share a folder, split by `persona: true` — a
  persona and an agent must NOT share a name; e.g. `researcher` is the persona, `research` the agent),
  `teams.yaml`, `contracts/*.contract.json`, `presets/*.preset.json`.
  When Pi declines project trust, omit the workspace layer and keep the remaining catalog sources.
- Personas/agents load ONLY from the user dir (`~/.pi/agent/persona/agents`) and project `.pi/agents` —
  the bundled `personas/`+`agents/` are a **seed source, not a live discovery layer**, so a fresh
  install shows NO personas until the user installs them. `/persona seed` copies missing defaults
  in, `/persona restore` force-restores originals (`src/core/seed.ts`). First-run auto-install is
  **opt-in**: off by default, enable with `PI_PERSONA_SEED=on` (guarded once by marker
  `.pi-persona-seeded`). Release prep: add the previous tag's digest
  to `LEGACY_SEEDED_DEFAULTS` for every changed persona/agent (the guard test in `seed.test.ts` prints the row).
  F8 and `/doctor` point to `/persona seed` when no personas are installed. Contracts/presets/teams keep a builtin layer (they aren't personas).
- `scripts/` — `drive.ts` (headless `pi -p` log) + `drive-status.ts` (its pure exit-code/status projection), `control-test.mjs`, `live-suite.mjs` (every strategy/mode against a real model), `exocom-smoke.mjs` (real socket/pipe round-trip, chat + semantic ask; run via `npm run smoke:exocom`). `qualify-host.mjs <installed pi-coding-agent root>` checks the source against an installed host offline; `exocom-collaboration-smoke.mjs` runs two real-provider sessions and needs `LIVE_MODEL`. `persona-evals.ts` and `second-review.ts` run the offline evals (`npm run evals`). `demo/` records the README GIFs: the real Pi TUI in a pseudo-terminal with scripted model replies (`record.mjs` → `render.mjs`; scenarios in `demo/scenarios/`, recorder dependencies live outside the repository — see the `record.mjs` header); `demo/svg.mjs` renders `assets/workflow.svg` to `assets/workflow.png`. `test/` — unit + integration.

## Adding a new X (data-driven — usually no core change)

Settings use `/persona-settings`, a registry-driven page in the shared window frame, independent of Pi's `/settings`.
Persona's preferences file is `<agentDir>/persona/settings.json` (version, sparse preferences,
per-persona model assignments, last selection). `src/core/settings.ts` owns row metadata and validation;
add/remove public preferences there rather than special-casing UI fields. Route every write through
`patchPersonaSettings`; exact null patches remove overrides without erasing concurrent edits.
The retired `config.json` and `state.json` are migration inputs only, archived as `.migrated` after
the canonical file commits. Malformed files remain untouched; never add a truncating fallback writer.
Scalar preferences load when the extension activates. Pi's native `/reload` reactivates the
extension, and native session replacement starts a fresh activation. The editor never auto-reloads
live workers. Model edits apply to future runs through the existing participant resolver.
`/persona reload` refreshes definitions. Pi owns native settings and compaction. The only Pi
settings edit is operator-confirmed `/doctor fix` for additive built-in user defaults. Keep the
TUI-only approval, profile and file guards and Pi lock contract in `extension/doctor-tools.ts`;
do not use Persona's preference store or write merged project settings into the user profile.
Initial persona selection runs at `session_start` in order: nonblank `--persona`, nonblank activation
`PI_PERSONA_DEFAULT`, effective native `piPersona.defaultPersona`, Persona profile
`preferences.defaultPersona`, and `lastPersona` when persistence is enabled. A reviewed handoff
uses the selection described above instead of ordinary startup defaults. Read the native key
through `pi.getSettings()` so Pi owns the project trust decision and the user/project merge. Startup
selection does not persist; explicit selection gestures use the existing persistence path.
Idle-compaction code is deliberately retained at the user's request behind a hard host-qualification
gate: no scheduler or lifecycle/input hooks while blocked, including with saved/environment opt-ins.
Context settings must report unavailability. Do not unlock by guessed future version, hide the block,
or patch Pi internals; qualify the upstream fix and the documented admission scenarios first ([docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#supervisor-continuity-and-the-idle-compaction-gate)).
Mind/Flow contribute supported current values through `pi-persona:settings:collect:v1` (`{ add(id, values) }`);
their five preferences share the same registry/file. Do not hard-import a companion or start services
while collecting settings. Flow port/idle changes are for the next shared-service start, never a restart
of a service other Pi sessions are using. Skill Optimizer remains independent.

1. **Strategy**: add `src/orchestration/strategies/<name>.ts` (export a `Strategy`), register it in `strategy.ts` `BUILTINS`, add a unit test. Declare `when` (one line), `roster` (positional roles, only where position matters) and `required` (param keys a call must carry) — the `council` tool description is generated from them (`strategyCatalog`) and refuses a missing required param up front; never hand-write a strategy list.
2. **Persona**: `personas/<name>.md` — frontmatter `persona: true` + optional `council:` / `orchestration:` / `delegation:` / `coaching: true`; runtime behavior is field-driven, never keyed to a persona name.
   Keep stance, skill interests, decision criteria and evidence standards in the body. Describe skill
   topics that can match different installations. The shared supervisor prompt handles skill discovery
   on user requests. Set `delegation.preferDirect: true` for supervisors that usually work directly.
3. **Agent**: `agents/<name>.md` — optional `tools`, `model`, `writeSet` (repository-relative paths the
   agent alone writes, e.g. `research` → `[.research/]`; inherited by a write-capable `delegate` leg that gives none, so
   the ownership gate sees a declared owner — declarative, never enforced), `isolation: worktree`, `mcp: true`
   (routes the leg through a child with its own MCP connections). A task can override the agent's
   MCP default. The child disables Pi's native MCP without an opt-in and inherits the supervisor's
   `--no-mcp`. A server that shares state by session id needs that id in the task.
4. **Team**: one line in `teams.yaml` (`name: [agent, ...]`), or per-member `- { agent, role, model?, skills?, timeoutMs? }` (`timeoutMs` = that member's idle window, the council counterpart of `delegate`'s) to build an ensemble of perspectives from ONE agent (e.g. `review` is one `reviewer` × 4 lens roles; `design` pairs `architect` + `reviewer` for `critic-loop`). Same-agent members are disambiguated in the live tree by a role hint (`reviewer · SECURITY`) via `rosterNodeKeys`/`roleHint` (`roster.ts`) + the SDK's per-run key (`sdk.ts`), so four lenses show as four steerable nodes — keep the seeding loops and the SDK key derivation in lockstep if you touch either.
5. **Contract**: `contracts/<name>.contract.json` (request via `outputContract`). **Preset**: `presets/<name>.preset.json`.

## Boundaries / deferred (do NOT rebuild as "missing")

- **`context: fork`** is deliberately deferred: `fresh` is the right child default. The
  **cross-process bus broker** is NO LONGER deferred — see the engine/broker bullet above and
  [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
- This repo is `D:\Sources\pi-persona`. Use explicit workspace paths in shells and sub-agent
  prompts; do not assume that an inherited working directory selects this checkout.

## Accepted diagnostics

- Two skipped Windows-only cases in `test/integration/child-engine.test.ts` (force tree-kill and external-signal handling) — intentional, do not "fix".
- `test/integration/broker.test.ts` (real socket/pipe round-trip) runs UNGATED on every platform,
  Windows named pipes included — it proved reliable across repeated runs; do not add a skip to it
  without first confirming genuine flakiness (see the v0.5 broker task report).
