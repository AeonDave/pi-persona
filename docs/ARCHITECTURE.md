# Architecture

See [`docs/README.md`](./README.md) for the canonical doc set index.

The design contract for pi-persona — the model, the binding invariants, the module map, and the
runtime seams. This is the **canonical design reference**: on any conflict, this document and the
invariants below win. For the user guide see the [README](../README.md); for the orchestration layer
in depth see [STRATEGIES.md](STRATEGIES.md); for the contributor quick-reference (commands,
conventions, gotchas) see [AGENTS.md](../AGENTS.md).

pi-persona's main extension uses Pi's coding-agent API (`@earendil-works/pi-*`, loaded via tsx/jiti — no
build step) for **supervised multi-agent orchestration**: async workers, live steering, cross-session
collaboration, and switchable personas. It fuses three concerns — delegation/engine, coordination/bus,
persona/identity — into one cohesive, cross-OS, data-driven codebase.

The package also includes an independently selectable entry for nested project instructions.
Supervisors and workers load it through Pi. It has no dependency on the orchestration runtime.
[Nested project instructions](REFERENCE.md#nested-project-instructions)

## The model

| Thing | Is | Lives in |
|---|---|---|
| **Persona** | the control surface: a supervisor identity (system-prompt body) + how it orchestrates | `personas/*.md` (`persona: true`) |
| **Agent** | a unit of work that gets spawned (prompt + model + enforced tool allow/deny); does not orchestrate | `agents/*.md` |
| **Strategy** | an execution shape (vote, loop, fan-out) authored as code on the SDK | `src/orchestration/strategies/*.ts` |
| **Team** | a named roster of agents a strategy runs over | `teams.yaml` |
| **Contract** | the structured shape a sub-agent returns, so votes/judges tally | `contracts/*.contract.json` |

A persona binds to an orchestration mode → which selects a built-in shape or a strategy → which
runs over a roster of agents → lowering to engine primitives + deterministic JS reducers. A persona
file *is* an agent file with `persona: true` plus the orchestration grammar; one frontmatter engine
parses both.

Persona names are data, never dispatch keys. Optional `delegation:` fields apply generic gates to any
builtin, user, or project persona: `requireBrief`, `outputContract`, `requireDisjointWrites`,
`requireFreshVerification`, and `verificationAgents`. The separate `delegation.preferDirect`
preference starts work with the supervisor and suppresses routine hand-off reminders. Explicit
worker and council calls still use the same permission checks. Council behavior remains independently
declarative through `council: { strategy, roster, params }`; a custom persona can compose any installed
strategy/team without a core change. Ownership intent follows the agent, not the caller: an agent definition
can declare the area it alone writes (`writeSet`, e.g. `research` → `.research/`), and a write-capable delegate leg that
names no `writeSet` inherits it before the gates run, so the disjoint-ownership and overlap checks see a
declared owner; a leg's own set wins, and the field stays declarative (nothing enforces paths at runtime).
Legs restricted to read-only `read`/`grep`/`find`/`ls`/`code_outline` tools do not inherit ownership defaults, so parallel readers do not conflict.
For each call, `tools/delegate-workspace.ts` resolves effective grants and inherited ownership
once. Admission, rejection diagnostics and the live tracker use the same classification. Pi's
tool inventory is read lazily and never cached across calls. Only original builtin readers and
this extension's own `code_outline` qualify; shell, MCP and unknown tools count as writers.
Single and batch legs share the launch path and effort metadata. The per-call concurrency
limit applies in both interactive and headless sessions. A serialized verifier is accepted only
after every material writer in that batch; otherwise the call fails before a child starts. The rule
also holds ACROSS delegate calls: a declared verifier cannot start beside a live material writer,
and a material writer cannot start while a declared verifier is still active, even a read-only one.
A later mutation requires a new check. This gate uses the current policy and the tracker's live
runs, not a second registry; it does not prevent edits by the operator or another process.
Disjoint ownership follows the same rule: a `delegate` writer requested while earlier writers still run
is a parallel writer, so its `writeSet` must be valid and disjoint from theirs (each run carries its
declared set in the tracker), and it cannot start beside a running writer without one, including a tracked
council run. The check runs once per call before any leg launches, so a batch never meets its own legs.

### The effort ladder (make the simple case simple; complexity is opt-in)

- **L0 — prompt-driven.** Just the persona body + the `delegate` tool, no orchestration block. The
  supervisor LLM fans out by its own judgement ("research X, Y, Z" → one sub-agent per item). Absent
  an orchestration block ⇒ pure L0.
- **L1 — declarative shape.** A persona `orchestration: { mode: parallel|pipeline, roster }` (or the
  `council:` tool form) runs a built-in strategy deterministically.
  A caller may borrow another installed persona's declared council with `council({ persona: "name" })`;
  this resolves configuration only and never activates or inherits authority from the target persona.
- **L2 — strategy file.** `src/orchestration/strategies/<name>.ts` on the Strategy SDK drives a
  richer shape (magi vote, critic loop, debate).

You climb only when you want determinism, structure, or reuse. Nothing forces the higher tiers.
The `council` tool is a gateway to all installed strategies, not a universal instruction to vote on
routine work. Choose a strategy when its topology adds value; MAGI and Judge retain their specialized
persona focus. The tool description lists every strategy with its `when`, positional roster and required
params, generated from the registry (`strategyCatalog`), and a call missing a required param is refused
before any run exists. A caller can supply ephemeral `members` with inline roles/models/skills instead of a
named team, without persisting a team or switching personas.

## Binding invariants (I1–I6)

These are the guardrails a contributor must not violate. They are enforced in code, not by convention.

- **I1 — Child-process is the correctness baseline.** `ChildProcessEngine` (`engine/child.ts`, spawns
  `pi --mode json -p`) is the reference backend; `InProcessEngine` (`engine/inproc.ts`,
  `createAgentSession`) is the runtime **default** but a swappable optimization behind the
  `StrategyEngine` seam. Behavior must hold on the child backend first; worktree isolation always uses
  the child engine. Opt to the baseline with `PI_PERSONA_ENGINE=child`.
- **I2 — Strategies are trusted project code, NOT a security sandbox.** Gated by Pi project-trust; the
  SDK is a constrained API *by convention*. Safety comes from **runtime limits, not isolation**:
  `RUN_LIMITS` (`maxChildren`, `maxConcurrency`, `budgetTokens`, `timeoutMs` idle window) are enforced
  by the SDK on every `agent()` call and by the engine per child. They bound ONE tool run (one
  council, `/orchestrate` or mandated run): concurrency, the child count and the token total are shared
  by every SDK of that run (`orchestration/run-budget.ts`).
  Token admission uses completed usage and is rechecked after queueing, so active legs can overshoot it.
  A limit never throws and never cancels: a leg it cannot admit resolves as its own `ok: false` result
  with `failureKind: "limit"` (the engine is not called, no child is used), legs already running finish
  and are kept, and each strategy decides what that means for its result. Nesting depth is not one of these numeric knobs — it is structural,
  capped at 1: full pi-persona activation short-circuits under `PI_PERSONA_DISABLE=1` (the
  **fork-bomb guard**), so no supervisor orchestration tools (`delegate`/`council`/`flow`) are
  registered. A broker-enabled child instead loads the minimal bridge, which registers only
  granted communication tools. On the child engine this is a one-shot env var
  set on each spawned process; the in-process engine instead shares one Node process across
  concurrently-building sub-sessions, so it ref-counts the guard (`inproc.ts`) to keep it set until the
  LAST one finishes. The in-process engine also excludes `ORCHESTRATION_TOOLS` from the child session
  directly (`engine/inproc.ts`) as a
  second line of defense, in case anything else ever left the extension active. `PI_PERSONA_LEG=1`
  rides alongside `PI_PERSONA_DISABLE` — a **dedicated** worker-leg marker, distinct from the
  user-settable `PI_PERSONA_DISABLE` kill switch, that a companion extension (e.g. pi-persona-mind)
  reads to tell a real delegated leg from a disabled supervisor. Never claim isolation from
  `fs`/`net`/`process`. This trust boundary does not relax tool-input validation or runtime capabilities.
- **I3 — Per-run pinning.** A run pins `contract@hash` at start; hot-reload affects **new runs only**;
  an active run never changes schema/logic mid-flight. `makeEngine`/`makeInProcessEngine` pin the
  contract on first use and reuse the frozen snapshot for the whole run. The same bounded schema
  validator admits files and programmatic definitions; nested object/array fields and enum lists
  are copied and frozen recursively. Both backends share value validation and path diagnostics.
- **I4 — Capabilities enforced at call time, never prompt-only.** Every tool call, delegate, and bus
  action passes one `EffectiveCapabilities` (`core/capabilities.ts`: `tools`, `delegateTargets`,
  `canUseBus`), resolved once on persona activation (deny-wins; `allow` present ⇒ allowlist; absent ⇒
  default-allow). Prompt text is advisory only. Declarative delegation gates are checked before spawn:
  required briefs, contract defaults, parallel write ownership/overlap, and stale concurrent verifier
  topology. Restricting `tools` keeps `delegate` unless explicitly denied; `canUseBus` is OFF only when
  the persona explicitly denies `intercom`.
- **I5 — Spawning is opportunistic by default; mandatory only when the persona declares it.** Two
  first-class cases: *opportunistic* (`mode: solo` / no block — the supervisor MAY delegate by its own
  judgement; never forced) and *mandatory* (`mode: strategy|parallel|pipeline` with a roster —
  the engine runs the shape; the LLM can't opt out, only do its part). A persona picks exactly one.
  Mandatory hand-off preserves runtime status: only `ok:true` becomes a ruling; failure/cancellation
  remains visibly unresolved and its fenced output is evidence, never an implicit success.
- **I6 — Adoption is a success criterion.** The opportunistic path must be *engineered to actually
  fire* — under-delegation is the explicit failure to avoid. The `delegate` tool description is
  compelling and model-agnostic; opportunistic persona bodies coach delegation with concrete
  heuristics; success is measured by delegations actually happening, not by the capability existing.

## Design decisions (D1–D7)

- **D1 — One engine interface, two backends.** The `StrategyEngine` seam makes strategies
  backend-agnostic; the concrete backend is an optimization/isolation choice (see I1).
- **D2 — One shared `core`.** A single frontmatter/YAML parser, one permission engine, one discovery,
  one config, one contract module, one set of env constants. `core/*` is **pure** (no Pi imports) and
  unit-tested — removing a whole class of two-parser / naming-mirror drift bugs.
- **D3 — Two authoring surfaces, data-driven.** `agents/*.md` and `strategies/*.ts` (files on a core
  SDK) — both lower to engine primitives + JS reducers. Built-in strategies ship
  **as files** and double as reference examples.
- **D4 — Personas are a thin layer over orchestration.** persona = identity + optional default
  strategy/council + generic delegation policy; the persona file is the control surface. Runtime
  code must not branch on a persona name.
- **D5 — Bias mitigations baked into the reducers.** Anonymise authors, shuffle order, keep-best
  fallback, preserved dissent, invalid-output quarantine — deterministic JS, safe by default (see
  [STRATEGIES.md](STRATEGIES.md#bias-guard-invariants-do-not-fix-these)).
- **D6 — Cross-OS by construction.** In-process avoids IPC entirely; only the opt-in cross-process
  bus needs OS-specific transport (Unix socket vs Windows named pipe), confined to the broker — so no
  fragile per-OS code lives in strategies.
- **D7 — Contracts are schema-defined and hot-editable.** The return contract lives in an editable
  `contracts/*.contract.json`; reducers read fields generically. Add/remove fields without
  recompiling. Hardened by I3 (hot-reload for new runs only). The contract both **instructs and
  validates**: when a spec carries `outputContract`, each engine appends `contractInstructions(def)`
  (the format, derived mechanically from the same pinned def it validates against) to the member's
  task — so ANY agent can be convened by a voting strategy, not just those whose `.md` hand-writes
  the JSON format.

## Module layout

The supported host is the latest stable Pi (currently 1.12.0). Runtime code uses its public APIs
directly; obsolete host facades, ignored SDK options and compatibility-only aliases are removed
with their callers. Genuine host failures remain explicit rather than fabricating session identity
or model availability. One-way user-data migrations and retained-history readers are separate data
contracts: they remain only while serving stored user data, not to support an older Pi runtime.

The `code_outline` boundary follows the same direction: `src/tools/code-outline.ts` owns bounded file I/O, the computed-from-read-bytes digest, fencing and formatting; `src/tools/code-outline-parser.ts` lazily resolves the installed WASM package entry and loads only the selected grammar on first execution. It disposes each parser/tree after synchronous extraction and retains no source/project cache. `src/core/code-outline.ts` is a pure AST walker over an already-parsed root and runtime metadata; it imports neither Pi nor the parser package at runtime and performs no filesystem access. Parser syntax errors fail closed. Extraction additionally enforces depth, shared traversal/helper-work and aggregate symbol-metadata budgets before materializing excessive state, irrespective of query or row limit. Accepted results retain exact match counts while storing only requested rows; a budget overrun fails explicitly and still disposes the parser/tree. These are extraction guards, not a synchronous-parser wall-clock timeout. C-family `.c` and ambiguous `.h` are explicitly labeled and use the C++ grammar, so this is not strict-C/compiler validation.

`show_image` keeps path admission in `src/image/local-image.ts`; it shares regular-file reads, cancellation and byte caps with `code_outline` through `src/io/read-bounded-file.ts`. Header parsing, preview resizing and presentation remain separate. Pi's public `convertToPng` handles JPEG/GIF/WebP, while `pngjs@7` decodes the normalized PNG. It has no runtime dependencies; because its interlaced decoder inflates internally without a byte ceiling, `src/image/png.ts` first validates the zlib stream against the calculated scanline budget with Node's bounded inflater, then checks decoded dimensions and RGBA size. Keep that guard if changing the decoder. The dependency is pinned, with a maintenance tradeoff: one npm maintainer and a release dating to 2023. The host converter has no cancellation parameter; cancelled results are discarded when it returns.

`viz` blocks are Markdown, not a tool: a tool would add its schema to every request and a round trip
to every drawing. `extension/viz.ts` registers one Markdown transformer. It is display only, so the
transcript and the model keep the source.

- `core/viz/` is pure: `spec.ts` reads a block, `formula.ts` parses arithmetic, `scale.ts` owns axes and
  statistics, `guide.ts` is the prompt text. The parser accepts the notations models mix, but refuses a
  block it could draw wrong.
- `ui/viz/` draws rows of text. Line and scatter charts draw on a `Plot`: cells in `plot.ts`, or pixels in
  `image/plot-raster.ts`, used only while the terminal shows images. A new kind is one drawing function
  in the `DRAW` table of `render.ts` and one line in the guide.
- `ui/viz/markdown.ts` finds closed fences, picks the terminal's best style and caches the 64 latest
  drawings. A message without a block returns after one search. Pi reads the transformer's rows as inline
  code with hard breaks, like its own Mermaid.

Each native row is its own image, one cell high. Axis labels share the row as text, and Pi can scroll, crop
or redraw it like any other line. Cached drawings keep their image ids, so Pi can reuse an image it has already sent.
Pi writes image rows without its left padding; the transformer adds it.

`core/terminal-glyphs.ts` is the one place that decides which characters a terminal can show, for charts and
image cells alike. Do not add another check of `TERM`, the locale or the platform.

The supervisor decorates Pi's `read` and `codemode` result renderers for terminals that need
image cells. Nested reads have no terminal rows. On first paint, `ui/attachment-preview.ts`
decodes the outer result's attachments (one read, up to six codemode images) with the same
bounds and cell renderer as `show_image`, never from printed paths. Restored rows share one
conversion slot; a row owns its thumbnails and requests one redraw per batch. Pi owns the
stored attachments and the model's input.

Pi appends native image rows independently of the result renderer. In a supervisor TUI with
auto-detected Herdr Kitty graphics, temporarily mask only the cached pi-tui image capability
for the whole TUI. Keep explicit graphics selections, color and links. At shutdown restore
the previous capabilities only if pi-tui still holds our exact fallback. No persisted setting,
environment edit, host patch or tool result rewrite.

Domain dependencies point toward the kernel: `core ← all`; the bus and Exocom transport/ledger
do not import presentation or the composition root. Orchestration composes engine, bus and core
contracts; persona policy configures orchestration. Host integration the engine needs, such as native
tool admission and frozen memory ownership, lives in `engine/`; process and host primitives live in
`io/`. Tools and UI adapt runtime contracts without becoming their source of truth.
`src/exocom/install.ts` is deliberately the
composition adapter for that feature, colocated with Exocom but allowed to wire persona,
engine, telemetry, UI, and tool surfaces; it is not part of the transport/domain layer.
`src/extension/*` contains extracted factory internals: at runtime only `extension.ts`, the child
`bridge.ts` and `project-instructions.ts` load them. They must not import `extension.ts`, which remains
the composition root. Other layers may use their types through `import type`; `import { type X }` still
loads the module. The
[dependency test](https://github.com/AeonDave/pi-persona/blob/main/test/unit/dependency-direction.test.ts) enforces this, a Pi-free core, a UI that
does not load tools, and no runtime import cycles.

Reuse follows ownership of a rule, not a common base class. Script jobs reuse the monitor lifecycle,
process adapter and archive, with exit-only behavior and separate IDs/history. Resource groups
share a view projection without mutating the runtime tree. Cards share a frame while their content
adapters retain distinct semantics. Timers, model workers and Exocom peers keep different lifecycle
and control contracts; merging them into a universal task engine would hide those distinctions.

- **`src/agents/`** — the agent definition (`agent.ts`: `AgentConfig`/`parseAgent`, the
  `persona: false` sibling of the persona parser; both share one frontmatter engine).
- **`src/core/`** — pure kernel (no Pi imports, unit-tested): `frontmatter`, `permissions` +
  `capabilities`, `contract` (+`parseContract`), `config`, `discovery`, `seed`, `fence`
  (`fenceUntrusted` / `attributeInbound`), `supervisor-prompt` (the supervisor's `persona` /
  `persona_*` prompt sections), `ownership` (`findWriteSetOverlaps` /
  `validateParallelWriteSets` / `writeSetPathError` — parallel write-set overlap, shared by
  `delegate` and `map`'s `ownership` param), `pi-compat` (the supported Pi version floor used by
  qualification and by `/doctor`, which reads the running SDK's public `VERSION`), `models`,
  `brief` (`buildDelegationBrief` — the per-turn delegation brief: live roster +
  standing hand-off default; and `buildExocomBrief` — the per-turn peer brief: live peers, the
  peer-vs-sub-agent split, and the relevance bound on an exchange), `nudge` (the
  runtime-reinforcement state machines `DelegationNudge` + `PersistenceNudge`, and the call-time wake
  guards `PollGuard` + `longWaitSeconds`), `code-outline` (pure syntax-AST symbol extraction from an
  already-parsed tree), `display-label`
  (`sanitizeDisplayLabel` — an untrusted name reduced to bounded metadata before interpolation
  outside a fence), `timer` (`TimerScheduler` — the pure alarm engine behind the `timer` tool), `time`
  (`formatDuration` / `peerSentLabel` / `sessionElapsedLabel` / `buildSessionAnchor` — the elapsed-time
  readings and the prompt-cache rule that sets each one's granularity), `types`.
- **`src/engine/`** — "run an agent → `AgentResult`", backend-agnostic: `child.ts`, `inproc.ts`
  (default), `adapter.ts` (child-engine adapter), `fallback.ts` (provider fallback),
  `spec-preflight.ts` (the one unknown-agent/unknown-contract preflight shared by both engines),
  `change-report.ts` (`captureStatus`/`diffStatus`/`renderChangeReport` — the shared-checkout status
  snapshot delta `src/extension/engine.ts` appends to a non-worktree leg's result; not worker
  authorship evidence, and unchanged status codes can hide further edits to an already-dirty path;
  pure over the injected `GitExec` from `worktree.ts`), `async.ts` (async tracker / peek), `worktree.ts` (git-worktree isolation),
  `stream.ts` (event → state), `handles.ts` (one bus-handle sequence shared by BOTH engines),
  `signals.ts` (`combineSignals`).
- **`src/orchestration/`** — the heart: `sdk.ts` (the Strategy SDK), `strategy.ts` (registry +
  `knownParams`), `strategies/*.ts`, `voting.ts`, `judge.ts` (anonymise-for-judge), `reducers.ts`,
  `roster.ts` (teams + `rosterSpec`), `render.ts`.
- **`src/flow/`** — the `flow` tool's runtime (the tool itself is `src/tools/flow.ts`; see
  [Flow scripts](#flow-scripts)): `sandbox.ts` (`runScript` — QuickJS WebAssembly VM, knows nothing about
  tools; the host is a map of async functions), `scope.ts` (the `AsyncLocalStorage` flow scope + the
  joined-run result shape).
- **`src/bus/`** — coordination: `inproc.ts` (handle-based mailbox: send/ask/reply/onMessage),
  `contact.ts` (child `contact_supervisor`), `peers.ts` (child `contact_peer`), `broker/` (cross-process
  relay, on by default: `paths`/`framing`/`messages` pure, `host`/`client` over `node:net`).
- **`src/exocom/`** — the external peer plane (the exocom section below): `plane.ts` (lifecycle —
  bind/join/teardown + reconnect), `activation.ts` (the exact optional-value CLI shim), `codes.ts`
  (persistent four-character alias allocation), `scope.ts` (home identity versus selected scope),
  `registry.ts` (scope-selected presence + stale pruning), `paths.ts` (pure path layout),
  `envelope.ts`/`inbound.ts` (wire format + the pure guardrailed delivery chain: hop cap, dedup,
  budgets, truncation, fence/attribute), `limits.ts` (constants), `guards.ts`
  (`SenderBudget`/`SeenMessages`), `ledger.ts` (scope JSONL work ledger), `untrusted.ts`
  (`untrusted()`/`UNTRUSTED_MAX` — the ONE sanitizer every surface rendering a peer-authored ledger
  field runs first, so a hostile peer's escapes or instruction-shaped text never reach output
  unfenced), `status.ts` (`formatLedgerStatus` — the ownership view `exocom_status`/`/exocom`
  render), `write-guard.ts` (`peerClaimFor`/`writeWarningReason`/`WriteWarnings` — the advisory,
  warn-once-then-allow guard on a `write`/`edit` overlapping a peer's open claim, built on
  `core/ownership.ts`'s path-overlap primitives), `wait.ts`/`gate.ts` (non-blocking join + inbound
  constrained-turn allowlist), `install.ts` (the feature's composition adapter: session-scoped plane +
  ledger + wait/tool/hook wiring).
- **`src/telemetry/`** — a generic, versioned observer/export contract for future plugins: projected
  lifecycle metadata only, never an agent-message router or control surface. See
  [`TELEMETRY.md`](./TELEMETRY.md) for privacy, retention, writer leases, and shutdown behavior.
- **`src/persona/`** — identity: `persona.ts` (parse + `expandCouncilPreset`),
  `controller.ts`, `gating.ts`, `orchestrate.ts`, `config-store.ts` (pure model helpers),
  `settings-store.ts` (canonical preferences, per-persona models and last-selected persona),
  The controller orders persona transitions, including the extension's persistence and Exocom
  reconciliation callback. Selection and cycling resolve at their turn in that queue. Shutdown
  invalidates queued work and subsequent transition steps; a Pi model change already awaiting
  authentication cannot be cancelled or rolled back. Capabilities change when the transition
  starts, preserving immediate tool-call revocation; model/effort/tool application is ordered,
  not an atomic host transaction.
  Startup checks the disposed state after each asynchronous handoff before opening telemetry;
  late authentication or Exocom reconciliation cannot acquire resources after Persona teardown.
- **`src/tools/`** — `delegate.ts`, `intercom.ts`, `exocom.ts` (the `exocom_list`/`exocom_send`
  tools), `exocom-work.ts` (claim/ask/answer/wait/release/progress). **`src/ui/`** — agent tree/overlay, model picker, `inspector-frame.ts` + `window-chrome.ts` (the one window frame and its title/rule/field/legend conventions), `wake-rows.ts` (the monitor/timer → tree-row projection), `presentation.ts` (the shared
  card-compaction/sanitization helpers behind the projection rules below), `usage.ts`
  (token/usage formatting, `ChildUsageLedger` / `toToolUsage` — sub-agent spend is
  attached as Pi `toolResult.usage` so the footer and pi-theme-1337's frame count it;
  leftover background-leg cost is published on the `persona-cost` status key; see
  [Companion status keys](#companion-status-keys)).
- **`src/loader.ts`** — the discovery loader (`loadDefinitions`/`loadContracts`/`loadPresets`/
  `loadTeams`), the concrete read-side of the discovery precedence table.
- **`src/bridge.ts`** — the child-mode-only wiring, loaded instead of the full extension when
  `PI_PERSONA_BUS` is set (a broker child); it also reads the one-shot registration token from
  `PI_PERSONA_BUS_TOKEN` and does nothing without a well-formed one.
- **`src/extension.ts`** — the supervisor's `ExtensionFactory` (default export `piPersona`).
  `package.json` `pi.extensions` names it and the independent `src/project-instructions.ts`. Tools/commands stay registered here; Pi lifecycle,
  prompt composition, the pending-ask tool gate, and engine construction were extracted to
  `src/extension/hooks.ts` and `src/extension/engine.ts`.
  Those modules must not import the factory. Helpers other layers share belong to the layer that owns
  them, never to `src/extension/`. The broker host (`SupervisorBroker`) is constructed
  before `installHooks`, so shutdown never reads it before initialisation.

## Explicit session handoff

[`/handoff`](REFERENCE.md#handoff-to-a-fresh-session) is a TUI command, not a tool, worker,
Mind operation or alternative compactor. `extension/handoff.ts` takes the native
`buildSessionProjection()`, never the raw archive. `core/handoff.ts` selects bounded text
and indents plain-text reference notes separately from an explicit goal. Without a goal, keep
knowledge across workstreams. Under pressure, protect summary and correction excerpts and sample
user messages and replies across the timeline. No external index, background capture or extra
request on normal turns. Treat generated notes as untrusted history. The review reuses Pi's
`ExtensionEditorComponent`. Its `app.message.copy` action copies the live expanded editor text,
never the visible rows, original draft or transcript. Copying neither submits nor closes the dialog.

The operator confirms a single tool-free request via the selected model's registry.
Record returned usage with Pi's `appendUsage` on the same source leaf (including if the
preview is later dismissed). Cancellation can leave no usage to record. Never charge a
different branch for a stale response. Recheck source, idle state, model and pending work
after asynchronous steps. The Git hint is an optional local observation, not verification.
The approved text crosses native `newSession` with parent tracking as plain editor text:
only the replacement context touches its UI. Pi creates the new runtime before `setup`. That
callback records just the persona name, provider, model ID and effort in a native custom entry.
Only `session_start` with reason `new` applies this selection through the new host. Do not copy
transcripts, credentials or grants, write preferences, or reapply the selection on reload or resume.
The destination resolves its own definitions. If the requested model or effort is unavailable,
warn instead of silently claiming it transferred. No automatic submission on this path.

A goal can request one independent external Pi, leaving the source open. The same generation
and editable review apply. A generated request to start work can offer a submit option, never
select it. An existing directory may be selected. Preserve Pi's profile independently of Persona's
storage override. Disable inherited Exocom defaults in the destination process; only an approved
join uses the current scope. Do not change the source or its preferences. The reviewed prompt travels through a
short-lived, one-use local file under the user profile, never argv. Launch is not task confirmation.

## The two engines

Both backends sit behind the `StrategyEngine` seam (`run(spec, onProgress?, signal?, onSteerable?) →
AgentResult`) and enforce three independent deadlines, all classified as `failureKind: "timeout"`
(never a provider reroute): `RUN_LIMITS.timeoutMs`, an **idle window** (no events for that long ⇒
abort); `PI_PERSONA_AGENT_MAX_MS`, an **opt-in hard wall-clock cap** — a lifetime ceiling, armed once
and never reset, that settles a busy-but-non-converging child (a loop that keeps emitting) the idle
window never catches (OFF by default = unlimited, so a healthy child has no lifetime ceiling); and
`PI_PERSONA_AGENT_STARTUP_MS`, a **startup deadline** (default 300000, `0` disables) that kills a
child making ZERO progress — no completed turn, no tokens, no streamed output. It fast-fails the
"never started" case the generous idle window is too slow for — notably a headless `mcp: true` leg
waiting on server startup or interactive sign-in. The first real progress cancels the startup deadline.

Both engines schedule long watchdog windows in segments within Node's maximum timer delay,
measuring elapsed time against a monotonic clock. They capture the last observed error at the
deadline, before cancellation can replace it. Idle timeouts also capture the open tool names.
Once an in-process run finishes, its watchdogs are disarmed. Closing a saved session has its own
bounded shutdown handshake and can still receive an explicit stop.

The idle window and startup deadline stay ARMED for every child, coaching or not — a blind exemption
that once disabled both while a child could legitimately block on a supervisor reply let a genuinely
stalled coaching leg run forever. Instead, when either fires, the source of truth is asked directly:
does this child have a live `decision`/`interview` ask outstanding right now? In-process consults the
bus (`hasPendingAskFrom`); the child-process engine consults the broker through the same shape
(`isBlocked`). A live pending ask re-arms the window; no pending ask means the silence is real and the
leg is killed. The hard wall-clock cap is the one ceiling that still applies unconditionally —
including to a coaching child blocked on a reply — so a supervisor that never answers still has a
backstop.

Stop and deadline handlers request `AgentSession.abort()` immediately. Aborting only the
underlying agent leaves Pi's outer prompt loop free to start another request for queued steering.
Pi can also report idle during prompt preflight (input hooks and credential checks). The worker
checks its lifetime signal before request preparation and around Pi's context transform,
even if a late start acquired a new SDK signal. A cancelled transform must not reach stream
setup, which can start cache warming before provider auth. Leave Pi's stream function and
shared model runtime intact. The cancellation gate does not wait for idle. For saved workers,
the bounded shutdown handshake joins the abort and the outstanding prompt before
`session_shutdown`. A rejected abort or a prompt still pending at the deadline cannot prove
the transcript quiescent.

In-process deadlines and caller cancellation are armed **before session construction**; the bus
consult that re-arms idle/startup only matters after construction, since no ask can be pending before
a session exists. Cancellation settles the run and releases its bus handle; a session returned late is
retired (the bounded `session_shutdown` handshake, then dispose) and a late factory rejection is
consumed. Pi's resource loader does not expose forcible cancellation — the recursive-extension guard
stays held until that factory settles or until the owning activation's shutdown deadline, which
restores the environment, so a reload always brings the next activation up as the supervisor. A
loader that never returns keeps running in the background (use `PI_PERSONA_ENGINE=child` for
process-level termination). Run settlement does not promise that arbitrary in-process code has
physically stopped.

- **InProcessEngine** (default) — a `createAgentSession` per sub-agent: cheaper, shares the host's
  auth/model registry, and **steerable** (inject a live user message into a running sub-agent).
- **ChildProcessEngine** (`PI_PERSONA_ENGINE=child`, the correctness baseline) — spawns `pi --mode
  json -p`, delivering the task over **stdin** (never argv — a long task would blow Windows'
  ~32 KiB command-line cap). Worktree isolation always uses this engine.

Tool grants have three distinct states on both engines: absent inherits Pi's session defaults, a
non-empty array is an allowlist, and an explicit empty array means no tools (`--no-tools` on the
child backend); denylists apply independently via `excludeTools`/`--exclude-tools`. The shared native
OS-tool exposure enables only Pi's already-registered `grep`, `find`, `ls`, and (on Windows)
`powershell` implementations for default toolsets. It never replaces custom tools, and it respects
Pi's allowlist/exclusion clamp, explicit `defaultTools` selections, persona gates, and explicit empty
worker grants. In-process workers add these tools with Pi's `+name` tool modifiers only when no
explicit worker tool grant, host `defaultTools` choice, or explicit supervisor CLI tool selection exists.
The CLI check suppresses automatic additions; worker grants remain independent rather than inheriting
the supervisor's complete CLI tool selection. Child legs activate the same host registry at session
startup, including the tool-only fork-guard path. Pi may download its `rg`/`fd`
helper binaries on first use; pi-persona adds no dependency, but does not promise zero network access.
Startup activation requires all four native base tools and preserves partial selections.
General and persona tool advice is a separate operator-only projection. A one-shot
`resources_discover` check follows all startup handlers, including MCP. Neither a preference
nor a notice authorizes activation. Only a confirmed TUI `/doctor fix` may persist additions
to Pi's user `defaultTools`. Pi 1.12 exposes the merged list, not a setter. Require it to match
the user field, retain implicit native additions, reject overrides of known implementations
as fix candidates and never promote project tools. Revalidate the session, selection and file
after confirmation. Use Pi's adjacent lock directory for a short exclusive edit and the same
bounded read and atomic replacement primitives as Persona settings; never rewrite other fields,
write project settings, start inference or reload the session. Recheck this lock contract when
upgrading Pi.
The SDK's mutable `noTools: "builtin"` initial selection is distinct from an allowlist; the public
API cannot distinguish a caller restoring all four base tools from implicit defaults. See the
[native-tool reference](REFERENCE.md#native-ossearch-tools) for this boundary.


A spec naming an agent or output contract that isn't installed fails before anything spawns, on both
backends alike (`engine/spec-preflight.ts`): the message names what IS installed, capped at 12 names.
The `delegate` tool runs its own earlier check with a different cap — `unknownAgentError`/
`unknownContractError` (`src/tools/delegate.ts`) reject a typo before either engine is reached, listing
up to 16 names. Same idea, two layers, two caps — see docs/REFERENCE.md's example.

`isolation: worktree` is fail-closed. It requires a clean Git checkout so the detached `HEAD` view
cannot silently omit staged/unstaged/untracked supervisor work; a non-repository, dirty checkout,
worktree creation failure, or a successful leg with neither a captured diff nor a returned unified
patch fails the leg — the base engine is never invoked against the real tree as a fallback. The
created worktree starts from the committed `HEAD` only: local ignored files are not copied into it,
and untracked ignored outputs are not exported. The original checkout's ignored files remain
untouched; tasks that need local-only inputs must recreate or provide them explicitly. The
worktree's initial commit is pinned before the worker starts. Export compares the final file state
against that immutable commit, so worker commits, later unstaged changes and new files are included
together. Git's display filters and color settings do not affect the patch. Its content and final
whitespace are preserved. If a text diff contains bytes the result cannot represent as UTF-8,
the export fails and retains the worktree. A successful export allows the temporary tree to be removed, including after a failed or
cancelled worker, except for a successfully saved delegate conversation whose tree is retained for
continuation. A worker that reports it may still be writing retains the tree without exporting,
including when it has no saved conversation. A session-backed worker must positively confirm
quiescence. Commit history is not applied to the main checkout. If export fails (including
the 1,000,000-character artifact limit), or execution throws after the worker callback begins,
the directory and its worktree registration are retained for manual recovery. The result identifies
the path, pinned starting commit and cause; it preserves the worker's available output, usage,
model and failure classification. Failures before worker execution still clean up the unused tree.
The path is checked without following replacement symlinks; a directory already removed or
replaced by the worker is reported as unavailable, never promised recoverable. Both outcomes
prevent automatic provider/main-model retry over an unexported attempt.
Without verification, if Git cannot capture the diff but the worker returned a unified patch, that patch is retained with
a warning that it was worker-provided and not verified against the worktree state; this does not
authorize deleting the unexported work. `compete` reports recovery locations even for candidates
that do not win, outside the blind ballot. There is no automatic merge, retry or recovery cleanup.
Ignored outputs and net-zero commit history remain outside the final-state artifact contract.

An explicit `AgentRunSpec.verification` adds a command gate before export. The run snapshots its
validated command/deadline before any asynchronous work. `engine/worktree-verification.ts` uses
the existing monitor process adapter and Pi shell configuration, with no separate scheduler or
archive. It pins the registered worktree directory identity before worker execution. The same
capture helper checks that identity and Git registration on both sides of each asynchronous
snapshot, even for recovery after a failed worker. A lost checkout invalidates the snapshot:
retain without export, even if the command exited zero. These observations are not an atomic
filesystem lock. Recheck supervisor and effective worker `bash` grants before starting. Before the worker edits anything, snapshot both possible trust outcomes for inherited
defaults. Neither alone can grant verification. Explicit worker tool lists still take precedence. No command runs on a failed or
non-quiescent worker, or without a nonempty Git patch from the pinned base. Only the captured
post-command patch can satisfy a verified run, never a diff in worker prose. Use the same export
for the report and the delivered patch. Cancellation withholds both snapshots from export.
At least one complete Git file patch from the input must survive; generated files cannot
replace the entire worker change. This is a minimum condition, not approval of a changed export.
The base commit and both SHA-256 patch digests travel
together in terminal metadata when available. A changed patch needs a fresh check; the command's
exit is not an approval of its own mutations. The command's own exit is the observed boundary: output already buffered is read
for at most 250 ms, then the pipes are released. A command that exits while a background process still
holds its output is an error (not quiescent, exit code kept): the worktree is retained without export.

`AgentResult.verification` and terminal-result metadata carry the runtime observation independently
of worker prose and body truncation. Command output is bounded untrusted data. A failed check is
terminal, never a provider-retry trigger: clean nonzero completion permits export but retains the
worktree; an uncertain process or directory state, or a command that leaves a background process
holding its output, retains it without export. Saved successful
continuations inherit the original verification command. See the [reference](REFERENCE.md#verifying-isolated-changes)
for bounds and host tool-policy integration.

The runtime binds `exportStatus` at export and derives the same compact verdict from the
structured observation on live and archived reads. A saved verdict contradicting its command
or hashes is invalid. Receipts without the field keep their canonical payload identity. The
operator's `/agents freshness` compares a complete, unambiguous receipt against the active
trusted Git root only. It checks the stored payload digest before use (corruption detection,
not authentication), rechecks access during capture and rejects unstable observations.
It never infers a patch from report prose, runs a recorded command, or changes the historical
verdict. It reads no other project or worktree by path from the archive.

Before a delegate, council or flow tool launch, the advisory in `tools/background-run.ts`
uses the current session archive's accounting. Delegate checks report slots separately from the
conversation directory's lineage and byte limits. Only requested saves, worktree delegates and
resumes need transcript quota advice. Under pressure the read-only preflight counts idle cache
candidates as possible space without reading their transcripts. It makes no claims, does not
reclaim storage and cannot veto execution. Strategy and script internals may
produce more reports than known at launch; the writer still decides at settlement.

Every git call is asynchronous so the extension host keeps
rendering, ticking timers, and serving broker sockets while a large checkout runs.

### Continuing a delegate worker

Only successful delegates with an intact saved or cached transcript can continue. `delegate { resume:
<latestRunId>, task, brief? }` starts a new tracked turn from the worker's native Pi conversation;
it is not a restart of a running or failed task. The new run retains the assigned alias, agent,
provider-qualified model, effort and other worker configuration. Current delegate gates, brief
requirements, launch pool, limits and interactive/headless delivery rules still apply. Overrides
require a fresh worker. Admission rechecks the owning session and branch, workspace, persona and
configuration. Before provider use, both engines fingerprint the worker's prompt configuration,
available skill catalog, selected skill contents, tool selection and registered tool definitions,
including input and output schemas. Object key order does not affect the fingerprint. If a
session predates output schema checks and a tool now exposes one, start a fresh worker because
the saved fingerprint cannot confirm the prior schema.
Pi recomposes other extensions' live prompt sections on each run. A missing, changed, busy, expired
or failed transcript fails closed.

New worker contracts also save per-component hashes so a rejected continuation can identify
changes to tool selection, tool definitions, the skill catalog, selected skill instructions or
prompt configuration. The original aggregate hash still decides admission. If the first contract
check rejects the continuation before inference, Pi can already have appended the new prompt and
an empty aborted response. Both forms are recognized: no content blocks (a stream abort), or
exactly one plain empty text block (Pi's failure handler, when Persona's pre-stream cancellation
gate throws). Usage and cost must still be zero.
Once the writer has stopped, Persona uses the transcript lease to verify
the previously saved bytes and the exact abort sequence before removing that tail. The original
successful run ID can then be used again once its configuration matches. Earlier failed attempts
without this check and transcripts containing other changes retain their existing integrity checks.

`conversations/store.ts` owns a separate native JSONL transcript beneath the persistent supervisor
session's directory and records branch-scoped lineage metadata in the parent session. Storage
uses the canonical session path, including its on-disk casing on Windows, so every alias of a
session shares one directory and its locks. Opening a
fork or a copy derives its own directory from its path and session ID. The exact
latest run ID selects the next turn; old IDs cannot fork an already-continued worker. One lease
serializes access until the writer is known quiescent, including after cancellation or a forced UI
settlement. A child-process launch records a pending writer before spawn and its PID immediately
afterward. A crashed supervisor's lease is reclaimable once each recorded writer is verified dead.
A crash before PID publication leaves an uncertain lease for manual recovery. The transcript contains
the worker's native conversation, which may include prompts, tool calls and results.
Availability lasts seven days from the last saved turn; admission and settlement
limits are 8 MiB per transcript, 64 MiB total and 64 lineages per owner. A running writer may cross
a byte limit before settlement, whereupon that transcript is not saved as a continuation. A fresh,
uncommitted transcript is removed once its writer is quiescent (a stopped or timed-out in-process
worker runs the same bounded shutdown handshake first, one cancelled while its session is still being
created waits for that factory within the same bound, and a settlement after a reload still frees it).
Ordinary first turns are a temporary cache, opted into rotation by `cached: true` on the
conversation record. The delegate tool uses the per-worker `retain: true` signal for a requested
save, not guesses from the prompt, alias or tool grants. Explicit saves, worktree isolation
(including agent defaults), retained worktrees and successful continuations never carry this
marker. A successful resume therefore promotes a cached turn. Existing records without the
marker are saved, not retroactively recategorized. Saved unexpired conversations are never
evicted on quota.

Under the admission lock, each admission first scans up to 256 directory entries to reclaim
transcripts that can never be resumed: those
with no recorded run (stopped, timed-out, failed or aborted attempts, and crash leftovers whose lease
owner is dead; a live, same-process or unknown owner is skipped) and expired lineages without a
retained worktree. Admission and cleanup check current conversation metadata on disk because another
Pi activation may have settled a newer turn. An unindexed transcript is deleted only when the
session file on disk, read under that key's lock, does not mention its key. Unreadable session
history or an unreadable session file deletes nothing.

The supervisor starts `conversations/maintenance.ts` at session start and repeats daily with an
unref'ed timer. Shutdown cancels the pass and waits only to the shared drain deadline.
It checks the current owner, sibling native
session files, and the other workspace directories in the active profile's `sessions/`, without
opening a session in Pi. Custom locations are not tracked outside the currently opened directory.
The native filename or a bounded header read supplies a candidate ID, never a path. Derive the
owner again from the canonical file and session ID and verify the header before cleanup. Never follow links below a discovery root, crawl a project
or modify parent history. Without proof of writer quiescence, leave the files alone.

Pi deletes a session by unlinking its file, with no event. An owner directory (also home to
`run-ordinal`) is named by a hash, so its parent cannot be read back from it. After the
per-session pass, each workspace directory is checked from the other side: read the header
of every file that could be a parent, whatever its name, and stop if a `.jsonl` file cannot be
identified. An owner that none of them produces is removed only when the directory and all its
files are older than the retention period, every name is one Persona writes, and every lock's
owner is dead. Seven days is what makes this safe without recording when the parent vanished:
by then its conversations could not be resumed even if the parent came back. A transcript whose
own header names an existing isolated checkout stays, as evidence for recovery; the other files go. Files are
unlinked one by one and the directory with a non-recursive `rmdir`, so anything added
meanwhile survives.

Cold scans prefilter by file age (seven days) and yield while reading native history. The
current session need not wait for file age to catch up with a restored timestamp. Maintenance
pages through all eligible keys. It takes only individual lineage locks, not the admission lock,
and checks the latest native index again under those locks before deleting. A completed
`forget` interrupted at unlink can finish. Keep the cleaned marker until a native tombstone exists;
a pending worktree decision stays pending. Never
delete a checkout automatically. Only a confirmed absent Persona checkout directly beneath
the current temporary directory stops protecting its expired transcript.

Under slot or total byte pressure, admission (and, for bytes, settlement) can rotate cached
transcripts, oldest first. Under the admission lock, check the latest owner-wide record, skip
pending cleanup, and take each candidate's lineage lock without waiting. Verify the file and
settled digest. Hold enough eligible candidates to cover the deficit before deleting any,
release their locks and remeasure. Rotation deletes only temporary transcript files, never
worktrees, native history or archived reports. Missing cache files and reclaimed expired turns no longer appear in listings.
If there is no room, ordinary work runs without a continuation or transcript quota notice;
requested saves still report failures. `intercom conversations` shows this branch's
availability and marks cached workers; explicit `intercom forget
{ to: <latestRunId> }` removes the transcript and any retained worktree, including unapplied changes,
without deleting archived terminal reports.

For a resumable isolated delegate, the engine retains the same registered worktree and its pinned
base after a successful export. A later turn validates repository ownership and registration before
running in that exact directory; a missing or foreign worktree never falls back to the main checkout.
A failed continuation retains the tree for recovery and cannot itself be resumed. Council and
strategy worktrees retain their existing export and cleanup policy.

### Provider fallback and model recovery

Transient retries inside one agent session belong to the host **Pi runtime**'s `retry.*` settings, not
a persona contract — pi-persona neither parses retry notation nor schedules its own backoff. Both
backends read the same resolved global agent directory (`PI_CODING_AGENT_DIR` for spawned children).

`buildEngine` wraps the chosen backend with **provider fallback** (`engine/fallback.ts`): a run whose
model's provider fails at call time (auth/outage/5xx/model-not-supported) can retry the same model id
only when the selection was unpinned/default, through the data-driven provider policy for that model
family. A provider-qualified `spec.model` is an explicit pin and stays strict by default. Only
`failureKind === "provider"` reroutes; abort/timeout/contract/unknown/agent are terminal — this
prevents an explicitly selected OpenAI or native Claude leg from silently moving to an unrelated paid
provider. (`"verification"` is a further terminal value that never appears on an `AgentResult` — see
`map`'s `verify` param in [`docs/STRATEGIES.md`](./STRATEGIES.md).)
An existing worker conversation never switches providers. A fresh worker may use the normal fallback
policy only after its failed writer is quiescent and its private transcript has been safely discarded.
Fallback accumulates billable input/output, cache usage, cost and turns across every executed
attempt through the shared `sumUsage` reducer. The final attempt alone supplies the outcome,
model/session metadata and live `contextTokens` snapshot. Fallback notifications and child-engine
progress callbacks are observational: a throwing consumer cannot interrupt recovery, process
cleanup or result settlement.

Strategy and council runs use a different, explicitly authorized recovery policy: the selected model
is tried first without arbitrary provider reroutes, then `makeSDK` may retry a `provider` or
`unknown-model` failure ONCE on the supervisor's current model. This main-only exception also applies
to saved and inline-pinned assignments; ordinary delegate provider pins remain strict. Missing main
models, repeated same-model attempts, stop/timeout/contract/agent/infrastructure failures, and exhausted
child/token budgets do not recover. Both attempts are accounted, and a warning plus result metadata
identify the switch. A per-role model assignment can supplement the legacy per-agent assignment;
preflight model selection includes external arbiters and other declared agent-valued parameters.
Live tree and telemetry labels resolve auxiliary actors and every repeated roster occurrence from
the SDK's exact, immutable attempt identity (`agent`, full `role`, explicit `model` and `thinking`),
alongside its unique node key. Short role hints and `#N` suffixes are presentation only: colliding
hints never discard a known model or borrow another occurrence's inline pins. Model assignments
and agent defaults are copied after setup when the engine is constructed, so a queued leg's display
cannot change with later persona/settings edits. Seeds use each actual roster member; lifecycle
updates use the actual attempt, including custom strategy calls and auxiliary actors in any order.
A recovery keeps the node key, changes its requested model, and clears the preceding attempt's Pi
effort observation. Terminal `modelUsed` and validated effort observations override intent only when
reported; an absent observation retains the current attempt's intent. Initial effort remains the
explicit spec request, never inferred provider cognition. Clearing an unknown model emits an empty
`model` string in a telemetry update, preserving the existing string patch contract without leaving
a stale previous model in consumers.

### Model assignment

**Model assignment repair is configuration, not execution recovery.** `/persona models [profile]`
is an explicit user edit in the Pi adapter: it reuses `resolveCouncilInvocation`,
`collectModelParticipants` and the canonical locked settings writer, without adding another roster,
model store or provider-routing policy. The active caller owns saved assignments even when borrowing
another council profile. Automatic discovery stays never-nag; explicit editing may replace saved or
agent defaults, but not inline pins. Host catalog refresh has a 20-second cooperative deadline;
reported cancellation/errors or a caller/session change leave assignments untouched. Selection uses
the refreshed host availability snapshot rather than treating all catalog entries as authenticated.
Cancelled rows preserve their old choices; accepted choices merge without clearing other personas.
Running engines retain their captured assignments. Missing credentials are classified at the engine
adapter boundary; only the SDK decides whether a main-model recovery is admissible. This separation
avoids a global reset or automatic repinning that could silently change billing and panel diversity.

The extension owns the derived candidate cache, keyed by session and base provider/model. Ordinary
turns reuse it; explicit catalog refresh invalidates the initiating key even after partial provider
failure. The settings UI supplies the refresh deadline and reporting, while the extension's refresh
adapter captures the key before awaiting the host. Briefs and nudges share the same callable-`models`
gate. Automatic model setup for tools, commands and mandated orchestration shares one
dialog queue; each run registers its stop handle before entering that queue. Aborting setup discards
its unsaved choices and removes only prompt markers created by that attempt, so it can be retried.

### Settings

**Unified settings.** `/persona-settings` is independent of Pi's `/settings`: a TUI page in the shared window frame, native
RPC dialogs, and a read-only `show` report. `core/settings.ts` is the public preference registry and
validator; the UI and environment precedence consume it rather than maintaining duplicate field lists.
`<agentDir>/persona/settings.json` holds Persona's version 1 profile, with sparse `preferences`,
`personas` model maps and `lastPersona`. `settings-store.ts` owns bounded validated reads,
cross-process locked field patches and atomic replacement. Null removes an exact override; unknown
top-level and per-persona fields survive unrelated edits. Malformed/unsupported files are never
overwritten: activation warns and falls back, while editing fails closed. Fresh read-only inspection
does not materialize defaults.

`selectionRevision` is a non-negative counter updated only by explicit `lastPersona` patches,
including re-selection of the same name. Model/preference saves never advance it. Companion scope
readers must use this semantic marker, not the settings file's mtime, as evidence of a selection gesture.

Legacy `config.json` and `state.json` are imported only if the canonical file is absent, then archived
as exact independent `.migrated` copies after commit. Archive conflicts preserve the original and warn;
an existing canonical file is never reimported. `PI_PERSONA_STATE_FILE` only selects a legacy import
source. No active legacy writer remains. Explicit public environment values retain startup precedence;
internal child/bus guards are not preferences. Definitions, credentials and native Pi settings remain
with their existing owners.

Except for a [reviewed handoff](#explicit-session-handoff), initial persona selection runs
at `session_start` after discovery in this order. Nonblank `--persona`
and activation-time `PI_PERSONA_DEFAULT` take priority over the effective native
`piPersona.defaultPersona` from `pi.getSettings()`. Persona then checks the profile's resolved
`preferences.defaultPersona` and, with persistence enabled, `lastPersona`. Pi resolves project trust
and merges its native project and user settings before exposing them through the API. The native
key selects an existing definition through the usual activation path and its capability checks.
Only explicit selection gestures update the profile's remembered selection and selection revision.
The disabled and bridge guards precede startup selection.
[Initial persona settings](REFERENCE.md#initial-persona)

Scalar preferences are activation-scoped. The panel marks saved differences pending and never
reloads automatically. Restart Pi or run its native `/reload` to apply them in the current session.
Native session replacement creates a fresh activation. `/persona reload` refreshes definitions.
The Models section selects the assignment owner independently of the viewed council/orchestration
profile, supports exact-key resets and keeps inline pins immutable. It patches the same file and updates
the resolver cache for future runs, never changing an already-running worker.

Mind/Flow settings use optional synchronous discovery on Pi's public event bus
(`pi-persona:settings:collect:v1`). The owning companion reports its current startup values; the same
central registry validates owner/type and renders only supported fields. Persona alone writes their
preferences in the canonical file; companions independently read their known fields, retaining
standalone operation with no hard runtime dependency on Persona. No collection call performs I/O,
starts services or wakes a model. Flow's desired port and idle grace apply to the next shared-service
startup, never to a daemon other sessions are already using. Skill Optimizer is outside this contract.

### Target mode and settlement

[`/target`](REFERENCE.md#target-mode) is a supervisor module, not a second agent loop.
The supervisor owns the pending-work snapshot: a child report can already be archived while
Pi's message queue is empty. A generic post-turn scheduler would ask for work ahead of that report.
`extension/target.ts` does not claim another plugin's `/goal`. Only the exact, single-use
`sendUserMessage` submission rejoins mandatory orchestration. Pi 1.12 exposes no acknowledgement
of preflight to the submitting extension: idle is not a rejection. Status is a read; wait for
`before_agent_start` or explicit intervention. Never retry a submission on a timer.

The public answer carries no control protocol. The optional supervisor signal `target_continue`
is model-only. Ordinary loadouts hide its declaration; a spent or revoked signal is also removed
from a reused request projection. No active tool list edits. Its isolated, successful result
terminates the batch and supplies the runnable tail. At `agent_before_settle`, require that same
result, current grants and ownership, fresh evidence, budget and no competing work. Do not write
a checkpoint, run a shell, consult a judge or schedule a wake. Count an extra at `agent_start`;
a veto consumes none. A later interruption can revoke a proposal. Steering arrives before Pi
queues the input: let the new input run without pursuit, not as a charged continuation. Only
non-aborted `agent_settled` confirms a final answer or check.

Pi 1.12.0 can issue a native request on the terminating tool result before a follow-up queued
by a later boundary handler. This also happens without Persona. Steering is drained first;
follow-ups are not. Target removes guidance and the signal and counts no extra. Do not abort
the queued user input, change its priority or rewrite the transcript to suppress native work.

`core/target.ts` distinguishes an answer from a passed command. Match direct native Bash structured
exit, final result ID and error flag. Only native file reads/searches can coexist with that
observation. Neither supervisor prose nor a worker result can verify the command. A new round
discards old exits. The outer `tool_result` hook fingerprints validated inputs and observations
before Persona folds output or adds notices. Reconcile against final IDs and error flags at
`turn_end`. Retain at most 256 fingerprints, not file contents. A different nudge, native shell
spill path or Codemode timing header cannot earn credit. This measures novelty, not value.

Ordinary failures revoke prior credit without discarding independent successes in the batch
or a later recovery. A Codemode receipt with mutation issues needs independent evidence.
A missing execution receipt can indicate denial. Only confirmed pre-dispatch mistakes (misrouted
Intercom tasks or invalid native read/search arguments) are recoverable without one. Never parse
an error message to tell a refusal from invalid arguments. Unusable checks and interrupted
shells still prevent an extra; no boundary executes a check.

A waiting target tracks live or queued supervisor reports, not private Mind or flow-internal
work. Match IDs in the actual delivery callback and consume that in-memory envelope once at
`before_agent_start`; never infer a delivery from display metadata. Other custom turns get no
guidance. Explicit collection elsewhere can exhaust the promised wakes; pause then. Other live
work can block admission without delaying a terminal answer. The current objective is projected
per request, including after native compaction. No restored authority, custom compactor or
Mind/Flow dependency.

### Supervisor continuity and the idle-compaction gate

Native manual and automatic compaction, including preparation and summary generation, remain Pi-owned.
After `session_compact`, Persona prepares
a bounded request-local snapshot of queued/running and pending uncollected runs, their available
session-backed result refs, and pending ask IDs. Persona attaches the timestamped observation to a
request-local copy of Pi's compaction summary, which the persona's prompt sections leave
untouched. The checkpoint belongs to the compaction entry's session and
branch. A retry observes the tracker again and the first successful assistant response consumes
the checkpoint. Session storage, tool results and wake delivery retain their normal contracts.
A checkpoint is historical evidence and cannot answer asks, collect reports or authorize a child action.

Idle compaction is retained behind a hard host-qualification gate. The entry point must return before
constructing its scheduler or registering any lifecycle/input hooks, regardless of saved preferences
or environment overrides. Context settings expose this block honestly. A version bump alone cannot
enable it; a future Persona change must qualify the fixed host.

The preserved policy is off by default, interactive-TUI only, 15 minutes idle and known current
context occupancy strictly above 40%. Unknown occupancy (never replaced by worker usage, session age
or zero), workers, orchestration, queued wakes, unanswered asks, pending input and nonblank drafts block admission.
Startup, reload and branch selection do not arm an episode. Real activity may arm a new one; an
attempt consumes its episode even on cancellation, failure or an above-threshold result. The blocked
idle scheduler adds no summary prompt or Mind memory write.

Reopening gate. The block is a reproduced host defect, not a missing threshold. On Pi 1.4.0 through
1.12.0, an overlapping manual `session.compact()` aborts an owned `ctx.compact()`: the first operation
clears the shared controller, so the second operation's failure handler dereferences an absent signal
("Cannot read properties of undefined (reading 'signal')", two `compaction_start` events, one
`compaction_end`). A public `{ cancel: true }` hook veto cannot prevent it. The tested correction keeps
a controller local to each operation and guards every shared cleanup by controller identity
([Pi #7738 follow-up](https://github.com/earendil-works/pi/issues/7738#issuecomment-6436968518)).
`node scripts/idle-compaction-host-check.mjs` is the offline host check (no provider, no network); it
fails on every affected host. Unlock only when the supported host passes it and the input, wake and
cancellation scenarios also pass: TUI input buffering, Intercom, Exocom and timer deliveries with no
loss and no duplicate wake, tested in the TUI and in each explicitly unsupported mode. Do not suppress
the exception, patch private host fields or intercept `/compact`. Do not claim quality or cost gains
from timing alone; the [paired coding pilot](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#compaction-and-a-corrected-convention) measured
one native-summary scenario only.

Constraints on any other summary path, which would need separate authorization and measurement against
native behavior: use public APIs only; never copy hidden reasoning, secrets or skill catalogs; no
history rewrite, handoff skill, new session or memory write during compaction; keep provider pins,
auth, billing and cancellation (a direct model call is not parity with native generation); show usage
for failed or cancelled attempts, with no hidden paid fallback and no retry after an abort; do not
mirror native settings into a Persona store. A context hook is not proof that a provider request
ran. Timers and passive monitors are not active workers, and their fired deliveries must queue safely
during compaction. Evaluate with deterministic checks first, with no universal cutoff, no fix claimed
from a judge's preference alone, and on Windows, Linux and macOS.

### MCP (and other `session_start`-scoped extensions) in sub-agents

The **in-process engine** creates an SDK session and calls `session.prompt()` without binding
extensions for `session_start`. Pi's built-in MCP extension opens its connections on that event,
so an in-process leg has no native MCP connection.

Set `mcp: true` in agent frontmatter or on a `delegate` task to route the leg through the **child
engine**. The child runs `pi --mode json -p` in the leg's working directory. Print mode binds the
extensions and emits `session_start`. Native MCP reads the child profile's `mcp.json` (normally
`~/.pi/agent/mcp.json`), the trusted project's `.pi/mcp.json`, and servers registered by extensions
in that child. It connects enabled servers in the background. Each stdio connection starts a server
process, and each HTTP connection opens a separate client. On `session_shutdown`, Pi aborts pending
MCP work and closes its connections. On Windows, if a launcher exited before shutdown and a
detached descendant still holds its output pipes, the child process can remain alive until those pipes close.

An extension that registers `/mcp`, such as `pi-mcp-adapter`, replaces Pi's built-in MCP support
for that session and supplies its own configuration, tools and sign-in commands. Persona passes
`--no-mcp` to child processes without an effective MCP opt-in or when the supervisor started
with `--no-mcp`. This flag controls Pi's built-in MCP extension. A replacement extension controls
its own startup.

**Shared state via a server-keyed backend.** The child gets its own MCP session, not the supervisor's
handle — but a server that keys state (workspaces, shells, artifacts) by a **session id passed as a
tool argument** lets a child that reconnects to the same HTTP endpoint AND is handed that session id
operate on the SAME server-side state. Put the session id in the task packet. (A stdio server whose
state lives in-process is genuinely separate — `mcp: true` there gives the leg its own clean session.)

When the supervisor already has the required artifacts, it can pass them directly to a worker.
When a worker needs MCP, grant access according to the server's tool exposure. Native tools use
names such as `mcp__<server>__<tool>`; `codemode` or `tool_search` can reach tools with indirect exposure.
Pass a backend session id only when that server requires one to reuse existing state.

### Boundaries kept on purpose

- The launch pool and a strategy's worker semaphore govern different resources. Merging them can deadlock a run
  that holds a launch slot while it starts its workers.
- The two engines share `StrategyEngine` and the stream reducer, not an implementation: in-process disposal
  and child tree-kill have different guarantees.
- Scripts reuse the monitor process lifecycle with their own admission, ids and archive; a general job
  framework would duplicate it.
- Cards, resource groups and F9/F10 are projections, never runtime agents.
- There is no report-body cache: the terminal-result list scans native history. Add retained state only for a
  demonstrated bottleneck.

## The supervisor prompt — Pi sections, never a replacement

Pi compares named system-prompt sections from run to run. Only changes add patches to the
transcript. For models that accept mid-conversation system messages, Pi can preserve the earlier
prefix. Other models receive the updated leading prompt. Actual cache reuse depends on the provider.
`extension/supervisor-prompt.ts` assembles Persona's sections from the live session and
`core/supervisor-prompt.ts` writes them into `event.systemPromptOptions` during `before_agent_start`.
Pi composes these options with sections added by later extensions, including its builtin `codemode`
and `mcp_servers` listings. If an earlier extension forces an opaque `systemPrompt`, Persona appends
its own contribution to that text. Pi projects the resulting text as the leading system prompt in
that case, so later sections do not compose and changes can invalidate the cached prefix.

Persona's sections follow Pi's own, including `project_context`, `skills`, `model` and `cwd`.
Pi owns the model identity and updates it when the session switches models.

| Section | Content | Changes when |
|---|---|---|
| `persona` | an `append` persona's body | the persona changes |
| `persona_runtime` | runtime-context rule, evidence rule, skill orientation, session-wake guidance | persona or grants change |
| `persona_visuals` | the `viz` format, only in the interactive terminal | never within a session |
| `persona_clock` | the session anchor ([time awareness](#time-awareness--one-rule-three-granularities)) | the session start or its validity changes |
| `persona_delegation` | allowed workers, teams whose full roster is available, and delegation guidance | roster, persona or grants change |
| `persona_exocom` | the Exocom peer brief (peers in name order) | peers or Exocom grants change |
| `persona_exocom_pending` | the pending ask, or a ledger failure | an ask opens or settles |
| `persona_model_candidates` | bounded shortlist for the active provider and base model | candidates or model-discovery access change |

With no active persona (including after `/persona off`), discovery describes the available
roster, call shape and result delivery without recommending delegation or solo work.
There is no persona body or routine delegation checkpoint. Tool feedback, current grants
and evidence rules still apply. The standing and discovery-only briefs share one
model policy, with catalog advice only when the `models` tool is callable.
Persona's own `delegate` and `council` declarations are omitted by `prepareLoadout` when
there are no installed agents or no permitted worker targets. This is a projection,
not a call gate: it never changes the active set, nested tool access or the stored transcript.
A host deselection of a registered `delegate` does not itself revoke the targets of an
authorized council. A persona denial does. The next request after a switch, seed or reload
uses the current eligibility. Flow describes only worker calls with eligible targets and
a callable tool. It
remains model-only. Do not toggle declarations based on guessed intent or recent tool use:
a change can invalidate a provider's cached prefix.

A shortlist update patches only `persona_model_candidates`, keeping the roster and hand-off guidance
out of the delta. Models that require a single leading system message still receive the full current prompt.

A `replace` persona's body becomes Pi's `customPrompt`, exactly as a `SYSTEM.md` does: it takes the
place of Pi's default preamble, tool list, rules and docs, while project context, skills, cwd and every
other section stay. A blank body contributes nothing. Builtin sections follow pi-persona's, so the
delegation brief is no longer the prompt's last word; recency comes from the reactive delegation
nudge, which lands in recent tool results.
If an extension loaded earlier has already forced the prompt, it is opaque: the same sections are
appended to its text, and the `replace` body is appended as a `persona` section.

Each section must change only when its source does, because Pi starts every run from an empty section
map and re-diffs it: a section that toggles between runs adds two patches each time. For the same
reason, per-run material stays out of the system prompt. The precise clock is a hidden
`pi-persona-clock` message. A mandated orchestration's ruling is a hidden `pi-persona-orchestration`
message queued for the run it was performed for. A request deferred behind a busy turn is replayed
with its ruling inside the same `pi-persona-deferred-input` message: a prompt typed meanwhile runs
first and would otherwise take a separate message. Its `details.task` holds the request alone; the
card shows that, and a loaded companion reads it as the user's input. Either
way the ruling is fenced and clipped to the completion cap, its receipt points to the saved report,
and it stays in the conversation for later turns.

## Runtime metadata is not a new user request

The supervisor system prompt carries one fixed runtime-context rule in the `persona_runtime`
section. It applies with no persona and with append/replace personas: it is protocol guidance,
not a user-like message. Identity,
skill-prefetch, clock and routine status metadata do not require repeated acknowledgements. Initial
setup and actionable questions still require attention; explicit user questions about metadata are
answered normally. Skill availability alone is not evidence that instructions were loaded or used.

The rule contains no interpolated handle or changing counters, creates no conversation message and
does not redact assistant history. Only an unnamed Exocom participant receives a naming request.
It disappears once naming succeeds. A failed naming tool result also suspends the request-time reminder
until the next user or incoming Exocom request. The failure remains visible and the identity
stays provisional. An old session may contain repetitive prose; updating the extension does not
rewrite it. Reload extension code with Pi's `/reload` (when delegated work has settled), not merely
`/persona reload`, which only reloads persona data.

A separate stable evidence rule is composed into supervisor and normal delegated-worker prompts,
independent of saved persona/agent copies and delegation nudges. Verification
must preserve the check process's own exit status rather than a downstream formatter's status;
missing status is unverified, not passed. Reports distinguish the actual command/API/source observed
from inference or a worker's claim. A digest being present or computed is not a verified match:
verification requires an observed comparison against the specified expected digest. These are model
instructions, not command rewriting or a guarantee of obedience. Documented project/platform skip
allowances remain explicit untested cases, not passed cases; unexpected or newly introduced skips
still block approval. The private tool-less Mind review worker retains its dedicated minimal
structured-output prompt.

## Selected skills on worker legs

`AgentRunSpec.skills` is an exact-name instruction handoff. When nonempty, both engines use
`engine/skills.ts` to resolve names against the worker's Pi skill registry and replace the native
`skills` prompt section with the selected instruction bodies, read once before the first model
request. Pi's frontmatter parser extracts the bodies; each includes its source directory for
relative references. Missing or `disable-model-invocation` skills fail the leg before provider use;
unreadable, invalid UTF-8, or oversized files also fail closed. The limits are 64 KiB per file,
256 KiB total, and 8 KiB for the encoded name list. A final `agent_start` check rejects an opaque
system-prompt override or a replaced skills section instead of silently losing the instructions.

Pi's `options.skills` metadata remains intact for installed discovery extensions to resolve
additional skills on demand; it is not duplicated into the prompt section. Empty or omitted
selection preserves Pi's native skills catalog. Skill selection grants no tool: capability checks
remain separate. The one skill-related grant runs the other way. A worker that keeps the catalog and has its
own tool list also gets `skill_search` (`withSkillSearch`), if the persona may call it and the agent does not
deny it, so an installed discovery extension can shorten the catalog ([measurement](EVALS.md#short-skill-list-for-workers--2027-01-02)). The handoff is worker-local, so concurrent legs
can load different selections without sharing body state. pi-skill-optimizer preserves an explicit
skills section, including catalog-shaped examples within it, and keeps granted on-demand loading.

A required skill in the structured field is not a request for the closest spelling. The
supervisor chooses from descriptions and project evidence. The architect, operator, research,
reviewer and scout seeds no longer suggest a nearest-name fallback for prose references.
Missing required guidance is a gap to report. Relevance is a model decision, not an extra
runtime gate, external retrieval engine or exemption from checking the result.

## Time awareness — one rule, three granularities

Pi's base prompt carries no date and no time, so from inside a turn five minutes of work and five
hours look identical. `core/time.ts` renders the durations that fix that, and the rule that
decides how precise each may be is a **prompt-cache** rule, not a taste one:

- **Messages can carry precise times.** Appending a tool result or a delivered message leaves the
  existing prefix intact. The timestamp contributes tokens to that message. An inbound peer delivery dates itself
  (`[rune] — reply · sent 20m ago`), and every settled leg reports its wall time on every
  tracker-backed path — the done/failed/stopped report, `intercom result`, and each
  settled line of a peek digest; a running line ends its turns/tokens parenthesis with
  `· running for <duration>` (not shown while queued).
- **Keep the start in the system prompt, the age in the message.** Each run uses one
  reading to validate the header and compute both. The existing hidden clock message
  gives UTC, local time with offset and zone, and coarse age (quarter hours, then whole
  hours and days). `timer now` gives a fresh timestamp without the age. The start is immutable,
  so elapsed time never patches a prompt section. This matters when Pi folds a patch back
  into a single leading prompt. It does not force provider cache reuse.

The anchor answers *"how long have I been on this problem"* rather than *"what turn is this"*
because it reads pi's `SessionHeader.timestamp` — the first entry of the append-only session file.
That is what makes it survive **compaction** (prompt sections are carried over, never summarized) and
**restart** (`/resume` re-reads the original start, not the resume time). Branching mints a new
session file, so the reading restarts there — correctly: the line claims the life of *this* session.

Both readings state an elapsed time as fact, so both refuse the inputs that would make that a lie.
A timestamp is accepted only when it names exactly one moment — `Date.parse` reads a zone-less
date-time as the *receiver's* local time, so two peers would print two different ages for the same
frame — and only when it is plausible: a peer age outside a 30-day window, or a session start in
the future beyond the skew allowance or older than a year, is corruption rather than a long wait, and degrades to an honest
label or to no anchor at all. A peer's timestamp stays a peer's claim; bounding the window narrows
what it can assert, it does not authenticate it.

## The three communication planes

Three planes with **disjoint vocabularies** — a concept name lives in exactly one, so "progress" is
never simultaneously a telemetry event, a routed message, and a UI source of truth.

- **EngineEvent** — runtime lifecycle/telemetry (`started · token · tool_call · completed · failed ·
  usage`). Feeds derived UI; never routed as an agent message.
- **Bus Msg** — semantic agent↔agent communication (`progress · decision · interview`, and sibling
  peer sends). `src/bus`. `progress_update` is a Bus message only, not an EngineEvent.
- **ProgressView** — a derived, read-only UI view computed from observed runtime lifecycles:
  EngineEvents, wake-source lifecycles, or the bounded local companion lifecycle below. Never a
  source of truth. The `f9` agent tree and `peek` digest are ProgressViews.

Steering is a supervisor-to-child control action, distinct from semantic Bus messages; requesting
steering does not establish that a blocking headless delegate call has been interrupted. The peek digest is
always a read-only ProgressView.

External telemetry is not a fourth communication plane: it is a generic observer/export contract that
future plugins may consume or produce, not an exclusive pi-persona protocol. It observes projected
events and cannot route, reply, steer, or otherwise control agents.

### Loaded companions and local activity

The local EventBus request `pi-persona:companion:v1` accepts `{ version: 1, respond }` and calls
`respond` synchronously with `{ version: 1, provider: "pi-persona", role, capabilities }`.
`role` is `supervisor`, `leg`, or `disabled`; `capabilities.memory` is `1` for a loaded supervisor or
delegated leg and `false` for a disabled supervisor. `capabilities.activity` is `1` only for an enabled
supervisor. Persona registers this responder before its bridge and disable guards. Pi owns the
subscription lifetime and revokes it on disposal/reload. Companions query the loaded extension;
settings files, package installation, and environment flags cannot establish its presence. This is
a cooperative local extension contract, not authentication or an OS permission boundary. Qualify
Persona and Mind together.

Memory ownership is queried through `pi-persona:memory-owner:v1` with
`{ version: 1, sessionId, respond }`. Its synchronous response is
`{ version: 1, provider: "pi-persona", sessionId, ready, persona }`, where `persona` is the actual
live selection or `null` for Persona off. The native manager/id/file must still match, and `ready`
remains false until Persona's session startup finishes. `pi-persona:memory-owner-changed:v1`
broadcasts that same descriptor on readiness, selection and shutdown. A companion loaded first
must not wait inside its startup hook for a later extension's hook; it can activate on the readiness
broadcast or its next fresh query. Canonical settings retain startup preferences, not live ownership:
`persist: false` selections still change this descriptor. Unavailable ownership never authorizes a
fallback to another persona's saved selection.

Each engine freezes the parent's memory persona when it is built. In-process children receive a
private ResourceLoader factory and their own native manager/EventBus responder; child processes
receive the versioned `PI_PERSONA_MEMORY_PERSONA` record only in that spawn's environment. Inherited
values are scrubbed before spawning. Neither route mutates a shared process-wide persona value.
Delegated legs expose this frozen owner while retaining their lean memory-only role, including an
explicit `null` owner when the parent had Persona off. The Mind review worker is the one build with no owner at all.

`pi-persona:activity:v1` contributes operator-only local-work rows through a closed record:
`{ version: 1, producerId: "pi-persona-mind", activityId, sessionId, phase, state, target }`.
`phase` is `inspect|stage|apply`, `state` is `running|staged|done|failed`, and `target` is
`project|persona|shared|project-long`; `staged` is valid only for `stage`. No memory text, paths, models, token
counts, or free-form output are accepted. Ingress matches the active native session and checks its
manager's current id/file. The producer also captures its native owner and scope across awaits.
The resulting `mind` row uses `kind: "activity"`: it has no agent count, steer/stop handle, wake,
stall badge, or `agent.*` telemetry. The F9 drill-in explains the local phase. Up to eight rows are
retained, with completed/staged rows evicted before live work; teardown and explicit persona
selection revoke old rows without cancelling workers. A staged row states that a proposal was
prepared and requires explicit apply; it does not claim that the plan remains valid indefinitely or
that model review is running.
Receipts remain in Mind's session-native cards; local activity events are not replayed on restart.

Mind may request one real async maintenance worker through `pi-persona:mind-worker:v1` with
the closed record `{ version: 1, sessionId, persona, task, respond }` (task at most 48,000 characters).
Persona checks the current native session and ready memory owner, actual persona, delegation and
memory permissions, the persona's raw delegate target rules for `mind`, and idle/no-pending-message
state. A strict target allowlist must include `mind`; explicit memory/delegate/target denies win.
No installed agent is required. Accepted
responses are synchronous `{ ok: true, runId, model, thinking, completion, cancel }`; rejection is
`{ ok: false, reason }`. `completion` resolves with
`{ status: "done" | "failed" | "stopped", ok, output, error?, resultRef?, model?, thinking? }`. `stopped`
means the worker was interrupted (user stop, memory-owner change, session shutdown). The 180 s worker
deadline is not an interruption: once it has fired the companion receives `failed` with the error
`Mind worker exceeded its 180 s limit`, whatever settles the tracker row afterwards, so it does not retry
a review that timed out.
Output remains untrusted data for Mind's bounded proposal parser, never executable code.

This is an ordinary tracked `mind` sub-agent in the tree and F9, sharing the launch pool, usage,
progress, stop/steer controls and terminal-result archive. Its private definition has an explicit empty
tool allowlist. Persona builds it, on both engines, with no memory owner: a loaded Mind stays inactive
inside the worker and adds nothing to its prompt. The contract serves Mind's explicit and knowledge reviews;
its automatic consolidation uses no model and no worker. Provider/model and thinking are pinned to the accepting session;
provider fallback is disabled. The worker has a 180-second cancellation ceiling; owner readiness or
selection changes cancel it. Mind can also cancel through its accepted handle. Settlement returns
to the requesting companion and retains operator failure reporting, but never wakes a supervisor
model turn. Native session teardown cancels it through the ordinary stop registry. Local inspect,
stage and apply operations continue to use activity rows; model work uses the real agent view.

A successful engine attempt whose nonempty, bounded response is syntactically invalid JSON may
trigger one additional model request. This is a fresh attempt using the original task with a format
reminder, not extraction or repair of arbitrary response fragments. It stays in the same tracked
worker and concurrency slot, with the original pinned model/effort, cancellation signal and
180-second deadline; the UI labels it `format correction 1/1`. Session, owner, idle and permission
checks run again before admission. Usage aggregates both attempts; if an engine throws after
reporting usage, that observed usage remains visible. Failed, empty or oversized responses do not
trigger correction, nor does syntactically valid JSON with an invalid schema. A second malformed
response is a contract failure with an archived report, never a third attempt. Mind still owns all
schema, provenance, freshness and application checks; valid JSON alone does not authorize a write.

## The comm plane in practice

- **In-process bus** (`bus/inproc.ts`) — a handle-based mailbox: `send` (one-way), `ask` (blocks for a
  reply), `reply`, `onMessage`. `contact_supervisor` (child→supervisor, gated by `canUseBus` and,
  for in-process children, `coaching: on`) and
  `contact_peer` (sibling→sibling) are the child-side tools bound onto it. Each unread inbox holds at
  most 200 messages; overflow evicts an old one-way note first, and an inbox full of live asks rejects
  new delivery rather than stranding a sender. Ask settlement (reply, timeout, abort, departure, or
  failed delivery) releases its timer/listener and unread entry; a previously retained question stays
  readable with `expectsReply: false`, so old questions never advertise an active reply id.
  Supervisor `intercom send` requires the exact bus handle from `list`, independently of runtime
  run IDs and displayed names. Its diagnostics distinguish an absent recipient from rejected inbox
  admission; a full inbox does not unregister its recipient or settle an existing question.
  Tool outcomes distinguish `answered` from unavailable, timed-out, cancelled and failed requests;
  delivery evidence is never approval. Headless questions remain nonblocking and unresolved, allowing
  only independent already-authorized work or a blocked/partial handoff. Pre-aborted calls perform no
  bus action, and replies racing cancellation are not reported as answers.
- **Sibling peer comm** — a strategy opts a run in via `AgentRunSpec.peers` (gated by `canUseBus`). The
  child gets `contact_peer` (`list`/`send`, ONE-WAY so peers can never deadlock; per-engine-instance
  scoping; a 20-send budget and an 8,000-character body limit, enforced before consuming a send). The
  engine's **delivery bridge** steers incoming bus messages into the child session, fenced with the
  sender attributed OUTSIDE the fence (`attributeInbound`, shared by both engines so the anti-spoofing
  format can't drift) — the same bridge delivers the supervisor's `intercom send`. `debate`/`pair`
  always use peers; `map`/`synthesize` opt in via `params.peers`; `magi`/`judge`/`fanout`/`compete`/
  `council-rounds` stay peer-less by design (independence is a bias guard — see
  [STRATEGIES.md](STRATEGIES.md#bias-guard-invariants-do-not-fix-these)).
- **Cross-process broker** (on by default; `PI_PERSONA_BROKER=off` restores pre-broker spawn;
  `bus/broker/`) — gives child-process runs, every `isolation: worktree` leg, and every `mcp: true` leg
  the same comm plane and **steer** the in-process ones have. It is a session-scoped (POSIX socket in a
  private 0700 directory under the OS temp directory, `<tmp>/pi-broker-<hash of home>/<hash of session>.sock`,
  chmod 0600 after bind; Windows named pipe under the session id), supervisor-hosted relay into the local `InProcessBus`: a
  connected child is indistinguishable from an in-process one, so the supervisor side (intercom, idle
  notifier, f9, peek) is unchanged by construction. Off ⇒ the host never starts and the child spawns
  byte-identical to pre-broker pi-persona (neither `PI_PERSONA_BUS` nor `PI_PERSONA_BUS_TOKEN` in its
  environment). Registration requires a per-child one-shot token: the supervisor mints 32 random bytes
  when it registers the handle and passes them in the spawn env as `PI_PERSONA_BUS_TOKEN`; the host
  compares it in constant time and consumes it on the first successful registration, so a departed child
  cannot re-register. Every credential failure gets the same `authentication failed` reply and the
  socket is closed. The host, not the child, decides label, run group and peer opt-in (the register
  frame carries only handle and token), and enforces
  scope: a child reaches the supervisor, or sends one-way `progress` to an opted-in peer of its own run;
  anything else is refused as an unknown recipient. Message bodies are capped at 8,000 characters,
  ids must be UUIDs and client-to-host frames are capped at 64 KiB. The bridge deletes the token
  from the child's environment once read, so the worker's tool subprocesses never
  inherit it; it stops another local process from claiming a handle, not a hostile worker. A socket
  directory that is not a real, user-owned directory, or a socket path over 103 bytes (a long `TMPDIR`),
  fails the start like a bind error instead of binding a truncated path. An invalid `send` or `cancel`
  from a registered child is answered with its `msgId`. Ask failures echo the originating `msgId` so the client
  rejects the right request immediately, and a client cancellation propagates only to that connection's
  own host ask. A one-way send gets a UUID-correlated host receipt; `delivered: true` means admitted
  to the bus, not read or acted on by the peer. Each child is limited to 64 pending receipts with a
  maximum 10-second wait. Abort, disconnect, a full or missing inbox, or a lost receipt reports
  `delivered: false`. It never waits for a recipient answer or approval and does not replay.
  A connected worker gives the broker 10 seconds to acknowledge ordinary registration. If the
  connection ends, peer discovery returns an empty roster and a late acknowledgement cannot reopen it.
  `extension/broker-host.ts`'s `SupervisorBroker` owns the lifecycle: it starts
  the host lazily on the first child-engine build and warns once on a failed bind. The broker subscribes
  to the local bus after binding and leaves endpoint teardown to the native listener. Broker and Exocom
  serialize POSIX orphan reclamation and recheck the identity of the socket that refused the probe.
  Children built while
  it's down spawn without a bus endpoint, so they never burn connect backoff against a dead socket;
  the next build retries; `/doctor` surfaces its state on one line. A dropped client connection flips the
  child-side bridge to `⇄ offline` and fails a fresh ask fast rather than hanging.
  A connected child exposes `contact_supervisor` when `canUseBus` is allowed; `contact_peer` also
  requires the run's peer opt-in. Granted custom tool names join a nonempty plain allowlist so Pi's
  host filter does not hide them. Explicit `tools: []` and exclusions remain restrictive. A denied
  semantic bus does not remove supervisor runtime steering.

### Presentation is a projection, not another comm plane

The semantic payload and its human presentation have different lifetimes. A result remains complete
for the supervisor and for explicit retrieval; the default TUI projection is deliberately small:

- async completions are coalesced and bounded fairly across legs; `intercom { action: "result", to:
  "<run-id>" }` retrieves one retained result in full and consumes a still-pending duplicate
  notification;
- drained bus messages have a separate session-local retention window: at most 256 messages and
  256,000 body characters across the bus, FIFO eviction. `intercom { action: "message", messageId:
  "<message-id>" }` retrieves a retained message, or reads a message still pending in the
  supervisor's inbox without draining it; it never interprets a message id as a run id.
  Oversized or evicted messages return an unavailable diagnostic — retention is not durable evidence
  storage;
- blocking asks are delivered in whole batches sized by content (`completionBatchSize`, the same
  function as the Exocom inbound batch): the leading asks that render within the 12,000-character
  bound ship together and the rest stay queued for the next delivery, so no ask is cut or dropped. A
  single ask larger than the bound keeps its head and tail (the tail carries the reply id) and its
  marker points at `intercom { action: "message", messageId: "<ask id>" }` for the whole text;
- a completion delivery includes unread non-blocking bus notes in its existing wake, so a worker
  finishing before the periodic inbox check cannot strand its last progress message. The combined
  report keeps the 12,000-character bound and retains message IDs for explicit retrieval. Inbox
  consumption commits only after the host send succeeds; active asks keep their separate reply path.
  Periodic inbox delivery uses the same snapshot, formatting budget and commit-after-send helper
  (`tools/pending-notes.ts`). Failed sends leave notes unread for retry; a message arriving
  during delivery is not part of that consumed snapshot. Explicit live result collection carries
  the same pending non-blocking notes in its tool response before suppressing the duplicate
  completion. Its separately bounded note block does not shorten the result page or change page
  offsets; partial unacknowledged pages and archived-reference reads do not consume notes. Active
  asks and messages outside the delivered snapshot remain unread;
- collapsed delegate/intercom/council/flow cards show state, identity, a short sanitized preview, and
  Pi's expand-key hint, each surfacing failure at the top in its own shape: the delegate card
  names each failed leg on its own line, and a failed council/flow card leads with the cause in its title;
- new completion cards persist bounded runtime settlement facts alongside the shared run-label
  snapshot (`ui/run-labels.ts`). Compact per-run states and durations come from that snapshot,
  never from parsing worker errors or reports. A clipped or misleading body cannot create another
  run's status line. Missing or malformed snapshots use a bounded literal history preview; expansion
  keeps the delivered report intact;
- async launch cards and targeted Intercom call headers use the worker's assigned alias,
  matching the tree rather than promoting its routing ID to display identity. Model and effort remain
  launch metadata; communication and status previews omit the model and retain it in expanded diagnostics. Launch/control receipts
  persist identity snapshots for history rendering; aliases never become routing keys. Colliding
  aliases carry a secondary ID, and legacy receipts without a recoverable name retain their ID fallback.
  Accepted steering receipts retain the exact sent message: collapsed cards preview it, expansion
  shows all sanitized text and the diagnostic ID. Delegate and council launches also retain the
  submitted task through `ui/launch-request.ts`; hidden requests always expose the host's expansion hint.
  Native tool cards share Pi's expand-key and mouse-click handling. A queued receipt does not prove the worker acted;
- async failures append a `pi-persona-run-failure` entry in TUI mode, with alias, agent,
  elapsed time and a concise cause. The entry stores the original diagnostic for expanded history
  rendering; it is operator-only and adds no model context or wake. Other modes, or an append
  failure, retain a bounded notification. The semantic completion follows its existing single-wake path;
- follow-up cards (`pi-persona`, exocom) retain their complete semantic content but render a bounded
  preview until expanded; terminal escape/control sequences are removed from the visible projection.
  Intercom and Exocom share the bounded `ui/communication-card.ts` snapshot contract: an attributed
  `from <name>:` line and a literal body preview, without transport bullets or model metadata.
  The bus snapshots the registered alias into each envelope, including broker-connected workers,
  so later worker disposal cannot erase sender identity. Snapshots are display data only; expansion
  always renders the original delivered source, including routing, trust boundaries and reply instructions;
- custom follow-ups and operator-only entries use the single composable frame in `ui/card-frame.ts`;
  `ui/session-cards.ts` supplies surface-specific content and status projections. The frame owns
  glyph-free lowercase headings, explicit textual state, width-aware layout and semantic theme backgrounds.
  Titles name the event and carry its counts once: `settled · 1 done, 1 failed`, `check-in · 2 running,
  1 done`, `stalled · 1 running`, `resumed · 1 running`, `timer fired · <label>`, `monitor exited · <label>`,
  `monitor event · watch ended · <label>`, `4 monitor events` (a busy-session backlog leads the body as
  `5 older events omitted`), `session restored`, `intercom question`/`exocom answer`/`intercom · 3 messages`;
  an unrecognized follow-up is a plain `update`. Queued runs are counted apart from running ones
  (`2 running, 1 queued, 64 settled` when the digest omitted runs). Follow-ups without display metadata
  are named only from their runtime-owned lines, drift-guarded against their generator: a monitor or
  script event line is anchored on its runtime id and every fenced output line is consumed as output
  first, so observed output can add no event, count or title; an alarm's label ends at its runtime id;
  queued/stalled are read only from the whole runtime suffix of a run line. A program event has one
  card, its wake: the model-facing text, so compaction keeps or drops card and model text together.
  Its expansion appends each finished run's retained log. The archived
  `pi-persona-monitor-log`/`pi-persona-script-log` entry draws nothing while that wake is queued
  (`wakePending`, queued before the archive observer runs) or on the current branch
  (`programWakeIds`, terminal event lines parsed with the same anchored parser, computed once per
  session id and leaf id by a one-slot memo created per extension activation, not once per rendered
  card); otherwise it is the
  fallback card in the same `<kind> <verb> · <label>` grammar, state and quoted preview. A single
  program event's state comes from its runtime-owned kind and, for an exit, the manager's own first
  status line. Assigned names retain their capitalization. Neutral
  information/unknown state uses `customMessageBg`, verified completion `toolSuccessBg`, attention
  (nudge/stall/stopped) `toolPendingBg`, and verified failure `toolErrorBg`. Only runtime-owned status
  evidence selects chrome, never peer/child prose. Colors are resolved from the active theme at render
  time (including pi-theme-1337); normal tools keep Pi's own shell rather than gaining a duplicate box.
  Expanded prose reports use the native Markdown projection in `ui/report-body.ts` (including visible
  trust blockquotes); receipts, live output, monitor/timer notices and raw diagnostics stay literal.
  Source payloads and fences remain intact. The native Markdown component is retained per report and
  invalidated for theme/layout changes, without a global transcript cache. Rendering never rewrites
  stored or model-facing payloads, nor creates a wake. Message cards use the host-supplied padding;
  entry cards read current `pi.getSettings().outputPad` (native 0/1, default 1), because entry renderer
  options do not carry padding. Titles, bodies and expand hints receive that outer padding once.
  The host's expand hint rides on the title row, `title (ctrl+o to expand)`, only when the whole title
  fits beside it; otherwise the hint takes a row of its own, as the last one, so a title's counts are
  never clipped to seat it. Every clip ends in `…`.
  An explicitly empty compact preview produces a title-only informational note rather than a false
  `(no output)` body; hidden full detail still exposes the expansion hint. Expansion remains complete.
  Custom message/entry consumers may opt into primary-click expansion with the additive optional
  `CardFrameContext.expansionKey` (the stable original message/entry envelope). The shared frame keeps
  only `{ lastHostExpanded, expanded }` booleans in a `WeakMap`, preserves a local click across host
  rebuilds while the host boolean is unchanged, and lets an actual host expanded-state transition
  override it. It uses Pi TUI's `MouseRegion` click contract (same primary-click/modifier/double-click
  behavior as native tool output); wheel, drag and nonprimary events stay unhandled, and complete
  previews do not consume clicks. `session-cards.ts` opts every registered type in. Native tool
  renderers omit the key and retain Pi's own click owner. The optional context field does not change
  the v1 query response shape; companions may adopt it independently. This state is frontend-only:
  it retains no transcript text and changes no delivery, persistence or wake path;
- loaded companions can reuse the same frame through the synchronous `pi-persona:card-frame:v1`
  presentation query: `{ version: 1, respond }` receives `{ version: 1, provider: "pi-persona",
  createCard }`. Mind queries at render invocation rather than hard-importing an optional package or
  caching a factory across reload. Missing, incompatible, ambiguous or throwing providers fall back
  to readable sanitized literal history, not a second card engine. This cooperative local UI port
  grants no memory, scheduling, tool or authentication authority. Native Pi tool shells and provider
  errors remain host-owned; no duplicate shell or provider-error replacement is introduced;
- literal control receipts and fallback errors share `ui/literal-tool-result.ts`: bounded collapsed
  text, an expansion hint only when detail is hidden, and full sanitized expansion. Tool errors use
  the host's `ToolRenderContext.isError`, not a presumed result field; semantic negative peer answers
  remain successful retrievals. Retained `exocom_wait` answers are prose reports and render Markdown
  when expanded. Native tool shells remain host-owned;
- the sticky agent and exocom widgets have fixed physical-row budgets: the shared width-aware
  `ui/compact-widget.ts` clips each already-budgeted row instead of letting native Text wrap it.
  Rows are styled spans (`ui/styled-row.ts`) painted with the theme the host passes at render
  time, never captured: names `text`, detail and clocks `muted`, connectors, separators and the
  overflow hint `dim`, glyphs and stall/wait/failure flags in their state tokens. Clipping shortens
  ordinary spans first; `keep` spans (those flags, with the gap before them) stay whole. Rows are
  inset one column, the host's own `Text(line, 1, 0)` padding; the widget appends no spacing row
  (the host spaces only above the widget block, and the gap toward the editor is the editor's and
  the theme's), so row `i` is drawn at `y = i` and is the click target `targets[i]`. The exocom
  widget's local row shows identity, persona and scope only — the session's own model and context
  are Pi's footer's — while peer rows keep model, context and traffic. F9/`/agents` and paginated
  `exocom_list({ offset, limit })` are the explicit detail surfaces, so a wide fan-out cannot push the
  editor off screen or dump an entire peer registry into model context. Agent-tree deltas share one
  16 ms widget composition per terminal frame; identical lines/status are not republished, hierarchy
  rendering uses one adjacency index, and the F9 overlay rebuilds lazily when Pi paints rather than
  once per streamed token;
- `/orchestrate` appends a durable, TUI-only expandable result card rather than a large
  notification; the supervisor gets the same text (fenced, 12k-bounded) once, as a passive next-turn message;
- an interactive `tasks` fan-out of two or more legs gets one container row, `delegate · N legs`
  (`k/N settled`), that never counts as an in-flight agent and leaves with its last leg. Settled leg
  rows retain a bounded terminal preview until then (4,096 body characters plus a retrieval hint);
  control handles close immediately. `ui/async-settlement.ts` only projects existing results: it
  cannot create a missing row, prolong a worker, alter archived text or add a completion wake;
- every group is inspectable in F9, independently of control permissions. `ui/agent-group.ts`
  derives a bounded, scrollable overview of worker descendants without counting run
  containers, timers or local activities as workers. Queued work is distinct from running work.
  Selection and drill-in/back navigation preserve worker IDs; a lost target consumes the next
  directed key instead of applying it to a different worker. The overview controls its selected leg;
  root-wide cancellation remains on the root in the tree;
- worker conversation data is a bounded, immutable projection owned by `StreamState` through
  `core/worker-chat.ts`, shared by the in-process and child event paths. `ProgressSnapshot.chat`
  reaches `AgentNode.chat` without entering `AgentResult`, completion messages, tool telemetry or
  stall accounting. Tool lifecycle `ToolEvent` remains payload-free. A snapshot has at most 128
  blocks / 96,000 text characters, with explicit truncation and no image bytes. Existing async
  retention owns completed snapshots. F9 also lists eligible saved delegates on the active branch.
  Selecting one reads its existing native transcript under the lineage lock, verifies the saved
  digest and follows the worker's active branch into the same bounded chat projection. It does
  not reopen a Pi session or create a second archive;
- `ui/worker-chat.ts` caches rendered blocks by identity, width and expansion; `ui/chat-viewport.ts`
  anchors reading to a block rather than distance from the moving tail. Search and visible-row
  slicing use the bounded snapshot. Tool data is literal and only captured diffs are displayed:
  rendering cannot execute tools, read current files, load child extension renderers or wake a model.
  Returning to the list preserves selection; detached views keep their last snapshot without controls;
- F9 retains at most eight reader states. Clearing a row for a new attempt retires its previous
  snapshot, search and scroll state. An orphaned reader survives only while open; leaving it,
  clearing the runtime tree or disposing the overlay releases its cached payload and rendered rows;
  `AgentTree.clear()` emits the lifecycle reset even when no runtime nodes remain;
- `/agents send` is an operator command over the same steering handles as F9. It resolves an exact
  run ID or unique current name, refuses ambiguous/unavailable targets and never falls through to
  a supervisor turn, launches a worker or implicitly resumes one. The callable model tool schemas,
  bus addresses and capability gates retain their existing contracts;
- overflowing sticky summaries preserve failure, pending-ask, stalled-worker, wake/activity and
  active-worker digests before the generic overflow line, in that priority order when space is
  insufficient. Hidden stalled workers get their own `⚠ N stalled` digest; hidden active workers
  exclude queued/waiting/stalled/settled rows and containers; each representative follows tree order
  rather than changing with each progress event. `… +N more` counts the tree rows the final
  selection does not draw (rows displaced by a reserved control and folded-away headings included),
  computed after the last selection step;
- `X` is not a directed key: it uses the complete runtime tree, independently of presentation folding,
  and acts on the whole stoppable set of leaf rows after a confirmation that
  states how many agents it covers, and a changed set is re-confirmed. The set is every agent leaf (wake
  rows excepted) plus any run root with a stop handle (council/flow/mandated runs), and `x` on such a
  root stops the whole run.
  `intercom stop` / `stop { to: "all" }` also cover tracker runs, `council` and `flow` included;
- Every pi-persona window, and Mind's F10, share the stateless `ui/inspector-frame.ts` geometry and
  painter. The local
  synchronous `pi-persona:inspector-frame:v1` query returns `{ version: 1, provider: "pi-persona",
  frame }`; the frame exposes `viewportRows`, `layout` and `render`. Every overlay uses 90%
  width, the same bounded row allocation and one-row margins (`windowOverlayOptions`); the painter
  uses the theme's `border` token and identical gutters. Inside the frame, `ui/window-chrome.ts`
  owns the shared content conventions: accent title, dim rules, titled input fields, key legends
  packed between entries with labels from the live keybindings, and `composeWindow`, which gives
  up rules, meta rows, field titles, the long legend, notice and title (in that order) before the
  body's minimum rows. F9 composes its views from those helpers; the model picker (an overlay at
  both open sites) and `/persona-settings` use `composeWindow`. The settings page stays in the
  editor slot, where Pi's native edit dialogs take turns with it, but is centred at the overlay's
  columns (`inlineWindowColumns`) and takes the same row allocation so Pi's footer stays on screen.
  The picker maps a press on its search row through `layout.top`, the gutter and the field prefix.
  Content owners reserve their actual header/footer rows,
  keep selection visible and page by the rendered content capacity. Height-only resize invalidates
  F9's layout. Native Input owns steering editing and receives focus only while composing.
  This replaces two drifting frame implementations; it introduces no shared selection, runtime
  controls or storage policy, and no new package dependency. Mind resolves the service when opening;
  an unavailable service prevents only the inspector from opening, with a reload diagnostic.
- the F9 overlay's *directed* keys (`x` stop, `s` steer) act only on the agent the ▸ marker still
  shows; if that agent settles and is pruned mid-keystroke, the selection re-anchors visibly and the
  keypress is spent re-aiming instead of aborting an agent the user never chose. ↑↓, ⏎, and the scroll
  keys never refuse;
- every agent-tree node carries `startedAt`/`lastAdvanceAt`; `LiveClock` (`src/ui/live-clock.ts`)
  repaints the sticky widget and the F9 overlay once a second while any node is running and stops
  itself once nothing is. Running/completed usage shares `formatUsage`: `↑` input and `↓` output,
  using copied existing cumulative usage snapshots, never context occupancy. `AgentNode.usage`
  keeps that snapshot independently of the compact activity text; F9 shows both, without summing
  parent totals with child totals. A new strategy attempt clears the preceding attempt's usage and
  report preview. A progress source
  providing only an aggregate shows a neutral compact count without `tok` or a fabricated direction. A running row shows elapsed time until it goes `STALL_FLAG_MS` (90s) quiet,
  then the same `⚠ stalled <duration>` badge the async peek watchdog uses. `x` marks the target
  `stopping…` at once and is offered only when a live stop handle exists; a refusal (no handle,
  already settled) surfaces as a one-line notice instead of silently no-op'ing;
- armed timers, active monitors and scripts are **wake rows** in the same tree (`src/ui/wake-rows.ts`, ids
  `monitor:<id>` / `timer:<id>` / `script:<id>`): rows, not agents. The countdown replaces the stall clock: a timer
  shows `fires in <d>` only, a monitor keeps its elapsed time (`<elapsed> · deadline in <d>`), so
  neither carries the `⚠ stalled` badge or `waiting for supervisor`. `x` cancels
  one through the same stop registry as an agent (the `monitor cancel` / `timer cancel` effect); `s` steer
  is never offered. They are excluded from the `X` stop-all count, confirmation and bulk stop, from the
  `agents=` count of the `persona-background` status (which gives them their own `monitors=` /
  `timers=` / `scripts=` counts), and from telemetry (`agent.*` events are agents only). They settle and
  leave like an async row: the final ✓/✗/■ goes to the tree change stream (telemetry excluded), not to
  the screen, because the update and the removal are synchronous and the widget frame is coalesced. They
  live only in the arming session, never restored. Raw monitor stdout/stderr has a separate passive
  observer: raw chunks feed bounded sanitized tails immediately, but full row/preview projection is
  coalesced per dirty monitor into the existing 16 ms widget frame, before its tree snapshot. Terminal
  events and cancellation publish the pending final tail synchronously; teardown clears pending state.
  This updates the widget and F9 without semantic events, model wakes, event-budget consumption or
  stall-clock credit. The same observer feeds a bounded session-native log
  archive (`src/monitor/archive.ts`): one plain custom entry per terminal/cancelled run, no sidecars or
  per-chunk writes. `monitor result` retrieves retained captures across reload/resume from the whole
  session tree, including sibling conversation branches: this archive is session-wide, deliberately
  not a projection of the active branch. Branch navigation changes neither visibility nor the shared
  lifetime budget. Restored logs never restore processes. Activation-unique monitor ids avoid historical result collisions. A finite
  lifetime serialized-byte/count budget includes all previous entries of the archive type, even
  unreadable versions. A saved session checks the on-disk count and bytes under a short per-archive
  claim before appending. Terminal results share the claim protocol and native owner and tail
  checks, not the lifetime log quota. After the first scan, accounting reads the newly appended tail. Session-file deletion owns log deletion; ordinary shutdown saves diagnostics,
  not deletes them. Operator-only expandable log entries do not create model context or extra wakes;
  each draws only as the fallback card for a run whose wake is not queued or on the current branch.
- `src/ui/resource-groups.ts` adds presentation-only Timers/Monitors/Scripts categories without
  changing runtime parentage, routing IDs or telemetry. Widget and F9 share fold state; clicks use
  Pi's public component mouse API in alternate-screen mode, with Space/Left/Right in F9 as the
  keyboard path. In the bounded widget only collapsed controls (categories and delegate batches)
  are reserved a row during a large fan-out; an expanded category heading drawn without any of its
  rows would only restate the wake digest, so it folds away and its row goes to legs. An expanded
  delegate heading (`▾ delegate · N legs`) is not dropped — it is the batch's fold control — but it
  keeps one of its legs under it whenever that leg plus every digest still fits the budget (a
  failed, then stalled, then waiting leg is chosen first); only when no leg fits is the heading drawn
  alone, its legs counted by the digests below. `projectAgentTreeSummary` in `src/ui/agent-tree.ts`
  owns this.
  F9 observes Exocom through its bounded peer snapshot/change subscription and grants no peer
  stop/steer controls. Peer heartbeat presence and agent execution state remain distinct facts.
- Scripts are exit-only sessions over the existing process lifecycle (`src/script/session.ts`),
  with separate IDs, eight-run admission and archive namespace (`pi-persona-script-log`). The
  `script` tool accepts literal executable arguments or inline source through Pi's shell resolver;
  stdin transport is honored when the host requires it. Both `script` and `bash` grants are
  required. Permission loss/shutdown cancels executions and queued wakes; restore notices count
  scripts independently. `src/extension/program-observer.ts` binds monitor and script lifecycle
  events to archive, rows and stop handles. The shared log renderer preserves bounded/fenced output,
  and synchronous startup rejection retains its actual error rather than a cancellation outcome.

**Terminal result archive** (`src/results/`, `src/extension/results.ts`) applies the same
ownership model to settled agent work: every terminal delegate/council/flow outcome (and each final
SDK leg result, after any model recovery) is projected — once, idempotently by immutable origin —
into a versioned session entry with an opaque `result:<UUID>` reference, independent from runtime
run ids. Each activation exposes a rolling window of the newest reports across all branches of
one owning session: at most 128 records and 8 MiB of serialized payload. Each record still caps
at 512 KiB and each body at 262,144 UTF-16 units with explicit truncation metadata. New records
evict the oldest from retrieval, never from Pi's append-only file. Absolute cursors do not shift until a reload;
a stale cursor resumes at the first remaining record. Expired identities cannot be reused.
Unknown, malformed or duplicate entries do not spend readable slots; conflicting identities
are quarantined. Unaccountable history disables persistence, not execution.
The window starts from the native snapshot and advances on local saves. Reopening includes
other writers' entries and drops memory-only saves. Forks rebuild from the entries they carry.
Native appends still check file ownership and the tail under a claim. There is no lifetime
report count or byte ceiling on disk. Pi retains all entries for usage and run-id recovery and
deletes them with the session; no report sidecar or session rewrite is involved.
`storage: "session-entry"` means the host accepted the entry — never an fsync guarantee; memory-only
retention is labelled as such. Retrieval is read-only: `intercom results` lists, `intercom result
{ ref, offset, limit }` pages (8,000 default / 16,000 max units, surrogate-safe), with no respawn,
rebilling, collection or extra wake; reading a page never returns the whole run hidden in metadata.
A `critic-loop` result carries an optional strategy-authored `criticReview` (outcome
and round count). Opt-in `defects` adds at most eight validated snapshots of open IDs
and available session-entry draft/critic receipt references. An interrupted or invalid final
review contributes no snapshot. `core/defects.ts` admits a whole review before updating
state and derives transitions; a critic must explicitly recheck each ID. IDs are local
to one loop. Descriptions and quotations are untrusted worker data, not metadata.
The archive includes checks in canonical identity and byte accounting, not body paging.
Neither prose, labels, a generator's structured fields nor execution status can create a
review. Older entries without checks remain readable. Absence of a review does not
tell us whether a critic ran.
Invalid page requests identify offset bounds, surrogate-interior offsets and invalid limits separately;
callers continue only with a returned `nextOffset`. Capture and explicit live retrieval share one
output-selection rule: for stopped/failed runs, a strictly longer partial that starts with the exact
nonblank terminal output is preserved as `partial-output`. Successful final outputs remain authoritative,
and unrelated partial transcripts never replace or concatenate with a nonblank terminal answer.
A saved result is not a live worker: the restore notice says runtime handles are gone while retained
reports remain readable. Archive listeners belong to the extension factory/tracker lifetime and are
installed exactly once. `session_shutdown` revokes that session's archive owner and clears its
captures. A later activation creates a fresh owner and capture context before the ordinary completion
listener observes terminal results for that activation; a late callback bound to the old owner cannot
append into the new session.

This is a UI invariant only: truncating a collapsed card must never be confused with truncating the
underlying result or changing a strategy's contract.

## exocom — the external plane

The `/exocom` command is a read-only status surface. Its inactive-state explanation derives from
the activation request, argument validation, effective bus and ask-closer permissions, and the
last startup error. `src/exocom/availability.ts` owns that projection; it does not start or authorize
the plane. Unknown command arguments receive usage instead of silently displaying status.

`src/exocom/` is a separate plane from everything above: every plane in "the comm plane in practice"
is **internal** to one supervisor's own run — hierarchical, keyed by that session id, talking to
children *it* spawned. **exocom is flat and external**: independent, top-level Pi instances sharing
one explicit scope — normally the same workspace, or a Pi that joined by code — discover each other
and message peer-to-peer, with no parent/child relationship. (intercom = internal comm; exocom =
external comm.)

Exocom supplies fenced one-way postcards and presence; chat `message` never mutates shared work
state. `src/exocom/ledger.ts` stores claims, questions, answers and progress; `src/exocom/collaboration.ts`
adds voluntary tasks, optional offers and explicit evidence excerpts. Tool adapters live in
`src/tools/exocom.ts`, `src/tools/exocom-collaboration.ts`, and `src/tools/exocom-profile.ts`.

A persona change can revoke participation before the next heartbeat. The live capability
check closes delivery immediately. On leaving the plane, keep already accepted, undelivered
postcards in one bounded in-memory snapshot for up to five minutes. Rejoin requires the
same session, an ancestor of the current branch (or the empty starting branch), scope and
agent directory. Restore the FIFO and reply context before opening delivery. If still muted
on reload, retain only the one-use reload authorization until readmission. Expiry, invalid
restoration and orderly shutdown report non-delivery without quoting peer content.
Pending ledger notifications and waits are not replayed; warn about interruptions instead.

A persona change pauses the transport, not the native session. Withdraw the registry entry
and stop the listener without announcing a terminal departure. Keep the receipt signer,
sender budget and duplicate filter in memory for that manager, session ID, physical profile
directory and scope only. A peer can then authenticate a reply receipt against the original
inbound context even when both participants paused. Never substitute a newly discovered
namesake or treat a failed receipt as success. Ending the activation discards the signer;
it is not part of the reload snapshot.

On Pi reload shutdown, `src/exocom/reload.ts` bounds a snapshot of accepted, undelivered postcards
and replies in a native session entry, including their fenced text and authenticated reply context.
Only the Pi instance that saved the snapshot can restore it. On reload its session manager must
present the snapshot ID within five minutes, for the same session, branch, scope and agent directory.
Spend the one-use ID only after transport, tool and ledger admission. A failed bind
leaves it pending at the original deadline. A rejected snapshot is terminal, even if part
of its FIFO was valid. Reply routing and hop context survive the handoff. Process exit ends it.
Ledger-backed asks, answers and offers retain their own lifecycle.
`exocom_ask` resolves its target through the live registry to a raw session id, never a display name.
Attribution is resolved by `from_session`, never the envelope's self-reported `from_name`.

A pending ask gates the participant to `exocom_answer` (`ok: false` declines), `exocom_name` identity
metadata, `exocom_status`, explicit collaboration reads (`exocom_task` list/get, `exocom_publish`
read, `exocom_profile` get), and read-only filesystem tools. Profile `set`/`clear` and all other
mutations remain unavailable until the ask is settled. The gate holds the model's own calls: work
admitted before the ask keeps running, a worker and the calls of a flow's script alike (an unreadable
ledger still fails mutation closed for every call). Pi's `codemode` can carry an answer in
`only` mode. Each tool it calls passes the same gate as a direct call. Only a matching parent
in a running flow's async scope identifies work admitted earlier. Naming does not settle an ask. The bounded
`pendingAskPrompt` explains the outstanding obligation. `exocom_wait` is non-blocking. Only an
activation that completed startup may release the session's claims, asks and tasks during shutdown.
A second process resuming the same native session in the same scope leaves the first process's
endpoint, ledger and reload handoff intact. If the owner's shutdown write fails, the next ledger
transaction prunes the vanished owner using the live registry, and `expireWaiters` wakes any
waiter left behind instead of leaving `exocom_wait` armed forever. This gate is cooperative
coordination for participating local Pi processes — not filesystem authorization, not isolation from
another same-user process, and not a delegate/council or task/run replacement.

- **Opt-in, OFF by default.** `PI_PERSONA_EXOCOM=1` or bare `--exocom` joins the current workspace;
  `--exocom=Ab0T` joins an existing scope by its exact, case-sensitive four-character Base62 alias
  from another cwd (Pi's flag API can't express an optional-value boolean, so the extension recovers
  the equals form from raw argv). Unknown/malformed/conflicting codes fail closed rather than falling
  back to the caller's workspace; selection is frozen for the session. Participation also requires
  the active persona's `canUseBus` plus the obligation closer `exocom_answer`, re-evaluated on every
  persona switch — a persona that loses either leaves the registry rather than advertising a peer that could be permanently wedged by an
  inbound ask, and rejoins once an admissible persona is active. OFF ⇒ no bind, no registry entry, no
  tools registered.
- **Discovery — a scope-selected file registry, not an elected hub.** A persistent alias map under
  the agent directory resolves each four-character code to its full 24-hex workspace identity
  (allocation is atomic, collision-aware, bounded); the code is a routing convenience, never the
  storage identity. Each instance binds its own socket (POSIX) / named pipe (Windows) and
  self-registers one JSON entry under `<agentDir>/persona/exocom/<workspace-hash>/agents/<session-key>.json`
  (a hash of the session id, so a read drops any entry whose filename doesn't match its own
  `session_id`), heartbeating it; discovery is just reading that directory. Dead-pid and
  stale-heartbeat entries are pruned on read — no host election, no failover. A failed send evicts a
  peer's entry only when its pid is dead: the entry is its owner's ledger lease, and its absence makes
  the next ledger commit forfeit that owner's claims and tasks, so an ack timeout, a signed nack or an
  unreachable live peer leaves it in place. Cleanup is
  ownership-aware (`session_id` + endpoint + signing key) and atomically claims an entry before
  deletion, so a failed/replaced session cannot erase a live replacement's slot.
- **Workspace identity is the Pi's actual cwd.** The chosen scope controls registry, endpoint, ledger,
  and artifact paths but never overwrites the member's home workspace identity. Peer lists, the
  standing brief, and `/exocom` label a peer as same-workspace or external without exposing its
  absolute `cwd`. External peers are full Pi instances that can inspect files in their own workspace;
  paths are never implicitly shared.
- **Postcards, asks and offers have different obligations.** `exocom_send` returns a `msg_id`
  immediately; a reply is another `exocom_send` with `in_reply_to` set. `target: "*"` broadcasts
  postcards best-effort. `exocom_ask` commits a targeted question that must be answered or declined
  (`exocom_answer` with `ok: false`); `exocom_wait` arms a bounded idle wake rather than blocking.
  `exocom_task` action `offer` is an optional,
  expiring invitation to consider an open task, targeted to one peer or the pool; it creates no ask,
  no answer obligation and no work authorization. Its default lifetime is one hour, capped at 24 hours.
  Signed immediate-wake frames are signals; the ledger remains authoritative when delivery is deferred.
  Only ask, answer and targeted-offer frames are sent over the wire (`ExocomWakeFrame`); claims, tasks,
  progress, releases and publications are ledger-only facts, and a valid non-wake frame arriving from a
  peer is dropped without a nack (the sender sees an ack timeout).
- **Task generations and atomic pickup.** `exocom_task create` records a voluntary objective and
  declared write set; creation neither launches work nor claims paths. The task's immutable
  `task_id` is its creation frame's `msg_id`; later take/progress/finish, offer and publish actions
  carry both `work_key` and `task_id`, so reusing a key cannot attach a delayed action to a newer
  task. A write-set task's pickup and overlapping write claim commit together under the ledger lock;
  competing overlapping pickups are rejected. Read-only tasks can be taken by a peer in another
  workspace scope. A task whose owning registry lease disappears becomes stale and cannot be taken
  over automatically. `exocom_task list` is paginated; `get` returns the complete bounded task detail,
  including the exact write set. `exocom_publish` attaches an explicitly authored bounded excerpt to
  one task generation; discovery pages titles and message ids, and the full excerpt is read by id.
  These excerpts do not grant access to a peer's terminal-result archive.
- **Cross-workspace writes are advisory-only in v1.** A repository-relative claim path has meaning
  only in the workspace that owns the selected scope, so a member whose home workspace differs from
  the scope cannot `exocom_claim` or create/pick up a write-set task (the tool and the ledger
  transaction both enforce the scope). It can still read shared tasks/evidence, take read-only tasks,
  send postcards, ask, answer (including decline), and release its own asks. Multi-repository write coordination
  would need a versioned resource namespace; paths from unrelated repositories are never compared as
  if they named the same files.
- **Reply routing is session-stable.** `exocom_list` shows human display names (`name`/`name#2`);
  sends and inbound reply hints use `name@<96-bit session hash>`, so a retained qualified target
  stays valid after a rename. Ambiguous suffix matches fail closed rather than guess. The
  authenticated registry entry (endpoint + signing key) is cached with the bounded inbound context,
  so a stale/pruned sender can't be retargeted to a same-name twin. A new endpoint or key
  for that same session invalidates a pinned reply before dispatch. A missing row does not
  prove replacement. This preflight cannot exclude a change after lookup; receipt validation
  is still mandatory. A threaded reply never reconnects automatically. The reply hint is CONDITIONAL —
  reply only if it changes what someone does — so a settled point can keep running on agreement and
  thanks instead of a bare `Reply:` making answering the default.
- **Identity is session-stable, persona is presence metadata.** `extension/identity.ts` owns one
  handle independent of Exocom. `agent_name` names a standalone session; `exocom_name` does the same
  while Exocom is active and refreshes presence immediately. A chosen name persists in a session-bound
  entry, survives resume/reload/persona changes, and is not inherited by a fork with a new session id;
  generic persona/agent names are rejected. Standalone naming is optional. Only while joined
  and unnamed does the `context` hook request a handle on user turns and custom Exocom wakes.
  It never adds an identity pseudo-turn after selection. `exocom_name` only replaces the display label — the
  registry key stays the session, so a rename can't take over another peer's slot or its inbound
  replies, and changing persona never changes the key or grants authority over another peer. Delegated
  workers keep the leader's `delegate.name` from launch, including peer/broker display labels.
- **Fenced and attributed from the REGISTRY, never the envelope — the security core.** An inbound
  message is head-truncated and delivered under a header the RECEIVER writes, above a body quoted by
  `fencePeer` (the peer flavor of `core/fence.ts`'s `fenceUntrusted`/`attributeInbound`). Attribution
  sits OUTSIDE the fence so a payload can't spoof its sender by closing the block, and the label comes
  from the registry entry keyed by the connecting session, never the envelope's self-reported
  `from_name`. A message over the inline budget spills to a scope-selected artifact file (a small
  preview stays inline); the spill descriptor (`preview`, `path`, `size`) is verified at the
  RECEIVER's transport boundary before anything reaches its model — the path must be the selected
  scope's own `artifacts/<msg_id>.txt`, a regular unlinked file whose size matches the declared one
  and sits between the inline cap and `ARTIFACT_MAX_BYTES`. The receiver then reads through one held,
  identity-checked descriptor, rechecks the source didn't change, and writes an unpredictable
  receiver-owned snapshot with exclusive creation — only that snapshot path reaches the model.
  Anything else is NACKed rather than exposed. Received snapshots join sender spills under the same
  TTL/file-cap cleanup, and the per-sender byte window charges only what crossed the wire (not a
  spill's declared size), so a legitimate large spill is delivered rather than refused as "budget".
  Transport guardrails enforced at the boundary: a hop cap (bounds only a THREADED reply chain,
  derived from `in_reply_to`; untreaded alternating sends aren't depth-bounded by the transport), a
  per-sender rate+byte budget, and a (sender, msg_id) dedup set so an at-least-once resend can't
  double-trigger a turn. An exchange's LENGTH is instead bounded prompt-side: the per-turn peer brief
  (`core/brief.ts`) carries a relevance bound — send only what changes what someone does — deliberately
  not a round count, since a counter can't see whether a round still serves the work.
- **Thirteen tools are lazy and fail closed.** `EXOCOM_TOOL_NAMES` lists `exocom_list`, `exocom_send`,
  `exocom_name`, `exocom_claim`, `exocom_ask`, `exocom_answer`, `exocom_wait`,
  `exocom_release`, `exocom_progress`, `exocom_status`, `exocom_task`,
  `exocom_publish`, and `exocom_profile`. Each tool rechecks effective persona capabilities at call
  time; the live accessor and active-tool set also deny calls once the plane stops, since Pi has no
  dynamic tool-unregister API. A joined foreign-scope peer has no `exocom_claim`. Admission requires
  `canUseBus` and a callable `exocom_answer`, because every published peer may receive a durable
  ask and must retain a way to settle it.
- **Collaboration and profile retention are bounded.** The ledger retains at most 64 tasks, 64 offers,
  and 64 evidence excerpts with a 128 KiB aggregate collaboration-state budget. Task descriptions cap
  at 2,048 characters; write sets at 64 paths of 256 characters each; progress/finish notes at 4,096.
  Evidence titles cap at 160 characters and excerpts at 4,096 characters / 8,192 UTF-8 bytes. Finished
  or stale tasks remain for up to one hour; expired offers remain for up to one hour after expiry, and
  evidence for up to one hour after publication. Active tasks remain while their owner lease is live.
  `exocom_profile` contains up to eight self-described capability labels (48 characters each) and
  optional `available`, `busy` or `away` status. Missing status is unknown. Profiles exist only for
  their live Exocom session and never prove skills, permission or availability.
- **Active-session delivery is bounded.** Each message is injected under the same byte cap
  whether plain text or an artifact descriptor. Bursts stay FIFO-queued; each rate-limited wake drains
  as many whole messages as fit, leaving the rest queued. A presentation cap on the collapsed card
  never discards the rest of the queue. A full inbox refuses new messages while still acknowledging
  accepted duplicates. Pending receipts remain deduplicated even after the normal seen-ID TTL.
  Startup and teardown reject arrivals until a live receiver can own them. Ordinary shutdown drops
  undelivered postcards. The bounded persona-switch and reload handoffs above do not
  provide persistence across a crash.

exocom never touches the delegate/council/broker path. One instance can be **both** a supervisor
(delegating its own children) **and** an exocom peer at once — the planes are independent and
independently gated. Whoever initiates a collaboration is merely the coordinator de facto: the plane
stays flat, and no peer gains stop/steer authority over another (that exists only on the hierarchical
intercom plane). The join code is not authentication: exocom is cooperative same-user, same-host
coordination between processes sharing one effective Pi agent directory, not a remote/network plane —
a local process able to modify that directory is already inside the trust boundary.

## Supervision & the waiting model

There is no `sync`/`async` switch on `delegate` and no `intercom wait`; the mode follows the session.

- **Headless (`ctx.hasUI !== true`, e.g. `pi -p`)** — the supervisor blocks on the delegate, council or
  flow call and gets results inline (returned once, unclipped; progress is only a `k/N done` counter), because nothing drains a follow-up after the
  single turn exits. A runtime constraint, not a model-facing choice. The legs are still tracked, but
  the status monitor stays off: the model is parked in the call and nobody reads a card.
- **Interactive (TUI and RPC)** — delegation is ALWAYS background: the call returns run ids at once
  and each result returns as an idle-gated completion follow-up (`intercom result { to: runId }`
  retrieves a settled run; `peek`/`steer`/`stop` stay available, which a blocking call could never
  offer). While the supervisor is doing independent tool work, a completed `turn_end` with
  non-handoff tool results can append one bounded, non-displayed `pi-persona-reports-ready`
  message to the existing turn. Only retained, settled, uncollected run IDs and statuses are
  eligible, after the last batch member settles. No labels, prose, usage, worker output or
  inbox payload. Skip headless sessions, joined flow legs, companion runs and unavailable
  Intercom. This is a point-in-time advisory; each run is offered at most once. It neither
  sets `continue` nor acknowledges delivery, alters tool results or consumes notes. Even if a
  later hook drops the proposal, the idle notifier owns delivery until explicit collection.
  With only background children left, the supervisor ends its turn and goes idle until a wake;
  it never sleeps, polls, or arms a `timer` to wait for a child or a monitor. The **peek watchdog**
  fires while async children run but stays SILENT unless there is something to act on. A newly
  detected stall (`STALL_FLAG_MS`, 90s) appends a durable, expandable operator-only warning showing
  the observed quiet duration, even while the supervisor is busy. A previously reported leg that
  genuinely advances and is currently below the stall threshold produces one **progress resumed**
  entry. Queuing, waiting, removal, settlement or a watcher reset never invent a recovery. Neither
  transition wakes the model; unread messages to the supervisor keep their wake path.
  Ordinary progress stays in the live rows/F9. The **routine status card** (`PI_PERSONA_CHECKIN_MS`,
  default `0`, off) is opt-in: a positive interval appends a durable operator-only compact ProgressView
  digest, never full transcripts. Episode entries replace a coincident routine card and restart its
  cadence. Explicit saved intervals are preserved. Live supervisor asks
  are derived from the exact engine handle's optional `isWaitingForSupervisor` predicate: tree/F9/peek
  show waiting, and the watchdog suppresses false stalls until the ask settles. Parent clocks advance
  with child engine events (liveness, not proof of useful work); parents are waiting only when every
  live descendant branch is waiting. The peek watchdog's clock is stricter (`madeHeadway` in
  `engine/async.ts`): a run advances only when assistant output, tokens or turns grew or a tool call
  completed, and raw tool-output chunks earn nothing, so a leg whose tool streams forever (`npm run dev`,
  `tail -f`) raises the operator-only stall card. A false advisory on a legitimately noisy long tool is
  accepted; nothing is killed and the model is not woken. A council or flow run is credited per leg. The
  tree/F9 clocks stay event-based.
  The operator (or a manual `/peek`) can steer/stop a silent child. The supervisor's net for one is the
  engine idle window (`RUN_LIMITS.timeoutMs`, 180s; startup deadline 300s), which kills it and returns a
  failed completion follow-up whose text says to raise the leg's `timeoutMs`; the opt-in hard wall-clock cap (`PI_PERSONA_AGENT_MAX_MS`, off by
  default) catches a busy non-converging leg.
  Two call-time guards (under `config.nudge`, `PI_PERSONA_NUDGE=off` disables both) stop the in-turn
  waits that would block those wakes: a repeated `intercom peek`/`result` whose answer has not changed
  (per scope; `steer`/`stop` reset it) is refused, then asks Pi to end the turn (`terminate` is a hint
  Pi honours when the peek is the batch's only call); a literal foreground `sleep`/`Start-Sleep` (>= 20s) in a simple command chain is
  stopped while background children run or are being launched (interactive only; a sleep prepared
  before a same-batch `delegate` is an accepted false negative). A `delegate` fan-out (`tasks`) is
  held and delivered as ONE completion follow-up when its last member settles, with every failed leg
  named and clipped on its own line; single legs and separate calls are unchanged. Held reports are
  dropped at session shutdown or reload (the running legs end first, see the shutdown rule below), and the `PI_PERSONA_ASYNC_RETAIN`
  default (64, the `tasks` cap) covers one whole call so early finishers stay fetchable. In headless `pi -p` the
  `timer`/`monitor` arm text says the process exits when the turn settles, so such a wake lands only
  if it fires before then.
  **`council` and `flow` are tracked background runs** (`tools/background-run.ts`, `createBackgroundRuns`).
  Interactive, each is ONE tracker run rooted at `async:<runId>`: a receipt now, ONE completion follow-up
  (`intercom result { to: runId }` for the full payload), and the same `peek`/`stop`/`stop all`/f9 reach
  as a delegate leg. Headless, the same run is launched and joined inside the tool call. Esc no longer aborts
  one; stop it by key. Ownership of the limits: a `council` run holds ONE slot of the delegate
  `maxConcurrency` launch pool for its whole life (`queued` until granted) and is classed as a potential
  writer; the strategy SDK's per-run semaphore gates the legs INSIDE it, so members never compete with
  delegate legs for pool slots; token budgets, the child limit, the delegation ledger and the fork-bomb
  guard stay in the SDK and engine. A `flow` root holds NO slot, is not classed as a writer and has no
  usage of its own: its script only calls tools, and the runs those calls launch take their own slots and
  are counted as their own spend ([Flow scripts](#flow-scripts)).
  A persona's `council:` defaults resolve unchanged when the call omits strategy, roster and params. The
  mandated `orchestration:` path stays PRE-turn and inline (its result is the supervisor's first answer),
  as does the `/orchestrate` slash command; that run registers its own abort under its root
  row, so shutdown ends the whole run. **Shutdown stops everything.** Every `session_shutdown` (reload,
  new, resume, quit) cancels timers, monitors and scripts, aborts every run, then waits up to ONE shared
  12-second deadline (`SHUTDOWN_DRAIN_MS`, above the child engine's 5 s kill grace plus 5 s last-resort
  kill and the in-process 5 s handshake) for every engine run to settle, the untracked `/orchestrate`
  and mandated roots included, and for the in-process leg guard to drain; a run that stops by
  itself in that window keeps its own stopped result, worktree recovery metadata and archived receipt.
  At the deadline this activation's guard holds are released by force; only then are stragglers force-settled as `session
  ended` and the broker closed, so a dying child keeps its pipe until it exits. Nothing is waited for
  when nothing is in flight. A reload therefore always brings the next activation, and the companions
  loaded with it, up as the supervisor. Operator-run results also reach the supervisor's next turn as a
  passive, fenced, 12k-bounded message.
  Progress tokens are labelled **cumulative input/output** (in the model-facing digest and expanded
  cards; compact rows use the agent widget's `tok`), not context occupancy; cache-read/write
  accounting is separate. Do not infer a full context window from that counter. File age or line-count
  changes alone likewise do not establish a stall, a passing test or completed work.
  **Restore honesty:** `session_shutdown` records lost run ids, timers, monitors and the run-id counter
  in a `pi-persona:runs` session entry (`core/session-runs.ts`). The next `session_start` (reload,
  in-session resume, `pi -c`; not fork or `/new`) tells the supervisor once through a passive `nextTurn`
  message, acknowledges it, and continues run ids so they never restart at `run-1` within a session.
  Shutdowns of separate activations merge any pending loss on disk. Restore checks and acknowledges
  the owning file's current notice under the same claim so a stale manager cannot replay it.
  **After a crash** no shutdown ran. The unclosed telemetry log proves it (its writer lease already excludes
  a Pi that is still alive), and `workOpenAtCrash` reads what was open from the launch receipts in the
  session file. The same passive notice follows, once. It states facts and gives the model no orders.
  Nothing is relaunched. Processes end with Pi: `endTreeWithPi` (`engine/child.ts`) covers an uncaught
  exception for worker, script and monitor trees. When Pi is killed and runs no code, Windows ends its
  direct children, while on Linux and macOS the bridge of a worker sees a new parent process and aborts
  its turn. Any other command (a script, a monitor, the shell of a default in-process worker) can outlive
  such a kill. The notice says so, and no recorded PID is ever killed later, because the system may have
  reused it. On Windows with Git Bash the same holds for an ordinary stop or close: in a compound command
  (`bash job.sh; echo done`) MSYS replaces the process, its Windows parent disappears, and `taskkill /T`,
  which Pi's `bash` tool and Persona both use, no longer finds it. Work launched from inside `codemode` leaves no receipt in the session file, so the notice
  cannot name it.
  Every `session_start` (fork and crash recovery included) first continues the counter past the
  highest run id the session file names (`highestIssuedRun`). Before launching, a persistent
  session atomically reserves its run IDs in a per-file watermark shared by every live Pi
  activation. A fan-out reserves its entire range before starting any leg. The file receipt scan is in
  [Companion status keys](#companion-status-keys).
  For a saved native session, independent Pi processes reserve ordinals against the same counter
  before launching a worker. Failed or interrupted launches can leave a gap. The next reservation
  uses the larger of the saved counter and the IDs restored from Pi history. In-memory sessions
  keep a local counter. Only ids matching a strict shape and capped counts are ever read back.
  Async failures are ALWAYS reported; the runtime `DelegationLedger` vetoes a blind retry loop (an
  identical agent+model+task delegation that failed twice is stopped before it spawns). Coaching is
  gated by `coaching: on` AND `canUseBus`.

**Runtime reinforcement of the hand-off default** comes as a standing part and a reactive part, because
a persona directive lives at the TOP of the prompt and its pull decays as recent tool output balloons:

- The **delegation brief** (`core/brief.ts`) is the STANDING half: live roster (agents + teams, with descriptions) and the hand-off default (the supervisor's role: it holds the
  objective, plan and judgement, applying the persona's criteria for involving specialists;
  quick, trivial or tightly coupled work can stay inline when hand-off overhead would outweigh the benefit; one decision-class →
  method line that a test checks against the strategy registry; model-sizing guidance and a cached provider
  candidate list), in its own `persona_delegation` prompt section every run. It regenerates from the live registry (so it can't desync) and
  filters to the active persona's `delegate` allowlist. It never dictates how MANY sub-agents; beyond the one class line,
  the shape is each persona's own method.
  The model snapshot is acquired once per session/base-model reference, refreshed on a base-model change
  or explicit `models` call, and reused across turns. Recommendations first stay near the current
  model's provider, textual name root and numbered major generation, then order distinct variants by
  relative cost band and numeric version. They do not fill spare slots with older or unrelated models.
  This affects discovery only; exact assignment and search retain the full eligible catalog.
  Relative cost hints use host prices against an uncapped recent-provider reference, never a
  model-name-to-tier table, and leave missing or zero-price metadata unknown. The LLM chooses task fit.
- The **nudges** (`core/nudge.ts`, on by default) are the REACTIVE half, landing in RECENT context on
  the event that warrants them:
  - **DelegationNudge** — a `tool_result` hook watches the supervisor's own tool stream and, when a
    delegating persona grinds heavy work by hand (output burn since the last `delegate`/`council`/`flow`
    crosses a threshold: 3 substantive calls and ~1k tokens), appends a compact labelled checkpoint
    (`Trigger` / `Scope` / `Action` and a `Model candidates` line for the session provider) to
    that command's result. The action names up to four eligible targets in order of first mention
    in the persona, then configured verifiers, explicit council members and finally registry order.
    Within one streak, a repeat with identical rendered roster and model hints keeps the
    trigger, scope, action and local-work exception but omits both lists. A change to either
    refreshes both. Compaction and tree navigation forget the hints without resetting backoff.
    It mirrors the checkpoint into a durable, expandable
    `pi-persona-nudge` custom entry for the operator. The entry is TUI-only (no duplicate model
    context or turn) and guarantees visibility even when a built-in/custom tool renderer suppresses
    result `content`. Direct work while a supervisor-owned background run is live does not count
    toward another routine reminder. Direct catalog discovery (`skill_search`, `models`,
    `tool_search`, `optimizer_tool_search`) and supervision calls neither add to nor reset
    the streak. This is a name-based presentation rule, not a permission or tool grant.
    `CodemodeSetup` exempts an outer native codemode result from routine credit only when
    its successful, nonempty `details.calls` exactly match the setup/supervision results
    observed with that explicit parent ID. Unknown, mixed, deeper or failed calls keep
    ordinary accounting. The bounded map stores only IDs and names (512 observations;
    overflow disables the exemption until reset). It clears on turn or agent end and
    session teardown. No script parsing or changes to surrender/error delivery.
    Independent of nudges, `core/codemode-feedback.ts` projects failed/cancelled edit and write
    ordinals from a successful native runner's final call snapshot onto its outer receipt.
    No tool arguments, errors or paths are relayed; inner results and script status stay intact.
    Companion maintenance and standalone scripts do not qualify as delegation.
    A successful hand-off resets the streak; a failed one keeps it and returns the
    same visible re-dispatch checkpoint.
  - `flow` is a hand-off beside `delegate`/`council`: a successful flow resets the by-hand streak and a
    failed one gets no re-dispatch checkpoint (its failure text is self-describing).
  - **PersistenceNudge** — the counterweight to premature surrender: a delegated leg's report carrying
    `[BLOCKED]`/`FLAG: UNKNOWN` gets a "don't bank it yet" reminder. Three delivery paths carry it
    (the inline `delegate`/`council`/`flow` result — headless only — background
    completion, and an explicit `intercom result` of a done run), but coverage isn't identical:
    the sync path scans the WHOLE tool result including failed legs, while `renderCompletion` scans
    only `status === "done"` runs by design — a failed background leg already gets a failure
    block, so a `[BLOCKED]` marker there doesn't also get the persistence note. Same marker, same leg,
    different counterweight depending on how it was collected.
    Nested calls through codemode's `ctx.executeTool` leave their programmatic result untouched.
    Pi's explicit `parentToolCallId` supplies the parent identity; call-id string shapes are never
    used to infer nesting. A bounded set of parent call ids carries report provenance through wrappers
    only while their output relays a surrender marker; the outer model-visible result alone gets the
    note/card. Suppressed reports produce neither, and turn/session settlement clears abandoned relay state.
  - **The off switch covers every path.** `PI_PERSONA_NUDGE=off` silences DelegationNudge entirely,
    PersistenceNudge on all three delivery paths (inline result, background completion, `intercom result`),
    and both call-time wake guards (`PollGuard`, the long-sleep block).

### Flow scripts

`flow` takes a JavaScript `script` (plus optional `args` and `name`) that the model writes and runs it as
ONE tracked background run: a receipt now and one completion interactively, joined inline headless.
User-facing contract: [REFERENCE.md#flows](REFERENCE.md#flows).

- **Sandbox** (`src/flow/sandbox.ts`): QuickJS compiled to WebAssembly (`quickjs-wasi`, pinned to the
  version Pi uses, loaded on the first call). The guest has the JavaScript built-ins plus `tools`, `log`
  and `args`; `process`, `require`, `import`, `fetch` and timers do not exist, and only JSON crosses the
  boundary. Limits: 256 tool calls (`FLOW_MAX_CALLS`), one run budget for what the script starts (below), 64 MiB, 2 s of computation between awaits (waiting
  does not count), 64 KiB of source, 1 MiB of result. Unlike a strategy (I2), a script is isolated; `node:vm`
  is not a boundary and must not replace the VM.
- **Admission**: `tools.<name>(args)` forwards to Pi's `ctx.executeTool` with the flow's own stop signal,
  so a call passes the validation, `tool_call`/`tool_result` hooks and permission checks of a model-issued
  call; never add a second admission path. A failed or blocked call is the value `{ ok: false, output }`,
  not an exception. `flow` is `model-only`, so a script cannot start a flow. A script error, the call
  ceiling, a stop or a replaced session ends the flow and stops what it left running. Each call is checked
  against the persona active when it runs.
- **Late registrations** (`src/flow/pending-tool.ts`). Flow reports an empty `reachesTools`
  list. A call to a tool missing from `ctx.tools` waits up to 60 seconds for the most specific
  pending namespace Pi reports. This covers reconnection while Pi keeps the old registration
  hidden. Pi's `ctx.executeTool` resolves the tool and applies current permissions after registration.
- **A script is not a turn**: the guards that protect the supervisor's turn leave a script's calls alone.
  An Exocom ask that arrives while a flow runs holds the model's own calls, not the script's (work admitted
  before the ask continues, like a running worker; an unreadable ledger still fails mutation closed). `intercom peek`/`result` from a script skip the poll
  guard and its state, and a script's `result` read carries no reminder for the model. Telemetry leaves a
  running script's open call, and a send it has not finished, to its own result (`inRunningFlow`); what a script leaves open closes with
  the next turn. Pi restarts nested ids at each turn boundary, so a reissued id gets a telemetry id of
  its own (`<id>#<n>`).
- **Joined runs**: `delegate` and `council` called by a script wait through the existing `runs.settle` and
  return the worker's own text in the nested result's `details` (`flowResults`), never the fenced report;
  the script's value has `results`, one entry per run at any count (one per `delegate` task, one for a whole `council`). A call is the script's when it runs in the flow's `AsyncLocalStorage` scope AND its id has the flow
  call's id as prefix (`flow/scope.ts`, `flowOf`): nested ids restart at every `agent_end`, and the scope
  alone also covers what a tool the script called left running, such as a timer that later wakes the
  supervisor. A joined run is an ordinary tracked run under the flow's row (steer, stop, archive;
  still a background leg interactively) and takes its own launch slot; a joined `delegate` saves no
  conversation for continuation. The flow root takes no slot, has no usage of its own and is not classed
  as a writer; a `council` a script calls still takes one slot and is classed as a writer.
- **Run budget**: everything a script starts draws on one budget (`FlowScope.budget`, a `RunBudget`
  with the `RUN_LIMITS` of any tool run): one count per `delegate` task or `council`, and the tokens of
  each run the script waited for, charged when it settles. `admitFlowRuns` takes all of a call's runs or
  none, after every other refusal of that call. A launch past the budget is the call's own `ok: false`
  result: nothing is thrown, no running worker is stopped, and the script returns what it has. A
  `council` keeps its own budget for its members; the token charge is what bounds them here. The token
  budget is an admission threshold on completed usage, so runs already started can pass it.
- **Spend**: a nested result is not stored, and Pi folds its usage into the calling result only while
  that call is open; a background flow's call has already returned. So a call a script makes (`delegate`,
  `council`, `intercom result`) bills nothing on its own result. A headless flow's own result carries the
  usage of those runs and names them (`details.settledRuns`), like a headless `delegate`. Interactively
  they stay in `persona-cost` as uncollected child spend, like any background leg, until the supervisor
  collects one with `intercom result`.
- **Deliberately absent**: an approval step, journal, resume, saved or named scripts, `/flow`, `/plans`,
  a mandated `mode: flow`, and a flow list in the delegation brief (the brief carries one clause on when
  a flow earns its place, beside the council methods). A decision for the operator goes between two flows.
- **Trust**: the returned value reaches the supervisor fenced and bounded like any completion; a worker's
  text reaches the script unfenced. Calling `ctx.executeTool` after the launching call returned works on
  Pi 1.12.0 but is not promised by Pi's documentation: `test/integration/flow-script-sdk.test.ts` is the
  guard at every host upgrade.

## Discovery & seeding

- **Authoring is optional.** Pi discovers the package's `persona-authoring` skill through
  the native manifest. No prompt router, tool or command is registered for it.
  After a successful direct `write` to a `*.persona.md` staging file,
  [the preview](REFERENCE.md#checking-a-persona-draft) checks the submitted text with
  `src/persona/draft.ts`, the native parser and the current trust-filtered catalog.
  It adds bounded feedback to the receipt, never reads a path or edits a definition.
  No patch is added to nested programmatic calls. This is not a loader, access check
  or transaction. Install only reviewed definitions in the normal directories.
- **Discovery precedence.** `builtin < user (~/.pi/agent/persona/…) < trusted project (<cwd>/.pi/…)`.
  When Pi declines project trust, personas, agents, teams, contracts and presets are resolved
  from the remaining catalog sources. Personas and agents **share a folder**, split by the
  `persona: true` marker. The loader reports a collision if a persona and an agent share a name and
  omits both definitions from the effective registries.
- **Personas/agents load ONLY from the user and project dirs.** The bundled `personas/`+`agents/` are a
  **seed source, not a live discovery layer** — a fresh install shows NO personas until installed.
  `/persona seed` copies missing defaults, `/persona restore` force-restores originals (`core/seed.ts`);
  first-run auto-install is opt-in (`PI_PERSONA_SEED=on`, guarded by a marker). When a release changes
  a bundled default, activation may call the exact-size/hash migration helper: it upgrades only a known
  pristine prior copy and preserves edited, linked, or unknown files. A migration can declare a bundled
  agent dependency; that missing file is installed first with no-clobber atomic creation, or the parent
  remains on its old bytes. Upgrades, dependency installs, and warnings are exposed in `/doctor`.
  The legacy digest table (`LEGACY_SEEDED_DEFAULTS`) holds the LF-checkout bytes of every shipped
  elite/swarm/MAGI-core version from v1.11.0, plus the v1.17.1 copies of every bundled persona. Release prep must add the
  previous tag's digest for each changed persona/agent; the guard test in `seed.test.ts` prints the
  row (and skips in CI's depth-1 checkout). With zero personas installed, F8 and `/doctor` point to
  `/persona seed`, like `/persona list`.
  Contracts/presets/teams keep a builtin layer (they aren't personas).

## Companion status keys

This companion contract covers three extension statuses published by pi-persona through Pi's footer data:
`persona` (the compact label of the active persona) and the two below. Companions only read them;
pi-persona owns all three. pi-theme-1337 reads `persona` and `persona-cost`, and — for its
end-of-run summary and terminal title only — `persona-background`.

- **`persona-background`** — everything that will report back later, as space-separated
  `kind=count` pairs in the fixed order `agents monitors timers scripts`, zero counts omitted
  (`agents=2 monitors=1 timers=1 scripts=1`, `timers=1`). Cleared (`undefined`) when every count is
  zero, and on `session_shutdown` (the agent tree is cleared). `agents` = in-flight agent leaves
  (`inFlightAgentCount`: running nodes without children, never a `delegate` header, wake row, Mind
  activity row or synthetic group); `monitors` / `timers` / `scripts` = running tree rows of that
  kind (an active monitor, an armed timer, an active script). Computed by the pure
  `backgroundCounts` / `formatBackgroundStatus` (`src/ui/agent-tree.ts`) from the same tree snapshot
  as the widget and published only when the text changes, so arming, firing, cancelling, finishing
  and every agent start/settle update it within one 16 ms frame.
- **`persona-cost`** — child spend that is NOT on a supervisor tool result yet (and so not in Pi's
  footer): `$0.423` below one dollar, `$2.50` from one dollar, cleared when it rounds to zero. The
  `ChildUsageLedger` adds every engine run and bills a tracker run once per instance (keyed by run
  id) when its usage is attached to a `delegate` / `council` / `flow` / `intercom result` tool
  result. On every `session_start` (startup, reload, new, resume, fork) the ledger is rebuilt once
  from the new session's `getEntries()` (`reconstructChildSpend`) — all branches, the scope Pi's
  footer sums. Only the two sums are restored, never billed run ids: a restarted instance cannot
  collect a historical run, so history never vetoes billing a new run.
  - *Counted records*: each canonically valid `pi-persona-terminal-result` record carrying an
    `originRunId` — a tracker run (`run-<n>`) or a top-level untracked root (`root:<uuid>`, below) — once per record
    identity, its `ref` (the same record twice is one record; two records sharing a run id are two
    runs). Per-leg records carry no `originRunId` and are never added beside the run or
    root aggregate.
  - *Billing*: a persisted billing tool result with `usage` claims the record its
    `details.resultReceipt.ref` names exactly (council/flow/intercom; nothing when that ref is not
    in the file), otherwise, per named run id (`settledRuns[].id`, intercom `runId`), the most
    recent record with that id that precedes it in file order (records are appended at settle
    time, before any collection). A record is claimed at most once and subtracts its own usage.
  - A billing resolving to no counted record adds and subtracts nothing: its run's record never
    reached the file, so its spend was never in the total. A billing can name no run at all only
    for council/flow when the archive saved no record (the receipt then carries a warning, no ref),
    which is that same case. No billing can double count: what is subtracted is a sub-sum of what
    was added.
  - *Invariant* (property-tested over random runs, collections, forks with reused ids and restarts):
    rebuilt pending = Σ counted records' usage − Σ usage of the counted records a billing claims,
    never negative in any field. Live and rebuilt totals agree within floating-point precision,
    outside the under-counts listed below; different summation orders may leave a rounding residue.
  - *Run ids the file names are never reissued*: before any launch, `session_start` continues the
    tracker counter past the highest `run-<n>` the file names (`highestIssuedRun`), then past this
    session's own shutdown entry. Persistent activations of the same file also share its run ID
    watermark, which covers runs whose native receipt has yet to land. The startup scan reads
    terminal records'
    `originRunId`; every `pi-persona:runs` entry (`issued` and lost run ids); and persisted tool
    results — `delegate` launch receipts (`runId`, `runIds[]`, `runs[].id`) and headless settles
    (`settledRuns[].id`), `council`/`flow` launch receipts (`runId`), and a successful live
    `intercom result` (`ok: true` with a `status`; its `runId` is the found run's id). Every other
    intercom `runId` echoes the model's `to` argument and is never read; malformed or out-of-range
    ids are ignored. A fork seeds its new watermark from the run IDs copied into its own file.
  - *Untracked roots*: `/orchestrate` and a mandated `orchestration:` turn record their
    top-level root with `originRunId: root:<uuid>` (`untrackedRootRunId`); its usage is the sum of
    the legs the engine wrapper already added. Tracked `council`/`flow` runs keep only their tracker
    record; legs never get one.

  A new session starts at zero, a fork shows the history it copied, and tree navigation (no
  `session_start`) leaves it unchanged. A run that settles after the session changed is dropped
  (`ledger.session()` token). Still under-counted after a restart: runs whose record was never
  persisted (memory-only owner, append failure, or a full archive in an older version); untracked roots in
  sessions written before root records carried an id (no backfill from key suffixes); an untracked
  root whose strategy threw (its record holds no leg usage); a tracked `council` run whose
  strategy threw without an abort (its record holds empty usage while the legs' spend was
  added live, and the settle bills nothing, so live `persona-cost` keeps that spend until the
  restart drops it); failed model-recovery attempts not
  folded into a leg's final usage; and, in files written before run ids were file-unique, a
  `delegate` billing (run ids only, no ref) whose run's record is missing resolves to an older
  record sharing that id.

## Cross-OS constructs

Never raw `child_process` — reuse Pi's helpers: `getPiInvocation()` (resolve the current `pi` binary),
`killProcessTree` (`taskkill /F /T` on Windows vs POSIX process-group kill), temp/path helpers. Always
attach an `error` listener to every spawned process and socket/server (an unhandled `error` event
crashes the host). Cross-OS is a regression gate: Windows AND POSIX child-spawn + process-tree-kill
must pass. The broker's transport is the only OS-specific code, confined to `bus/broker/`.

## Error-handling & lose-nothing invariants

- Per-run `AbortController`; recoverable failures return `AgentResult.error` + diagnostics, never
  silently lost. A throwing ENGINE call becomes that leg's own `ok: false` result (`legFailure`,
  flagged `infrastructure: true` so failure-punishing consumers can tell it from a model-side
  failure), so one blown leg can't discard the fan-out's completed — already billed — siblings.
  A rejection that reaches `sdk.parallel` is run-fatal by construction (a throwing host
  callback or thunk; a run limit is not one — it is the refused leg's own result): the batch stops pulling new items and rethrows the FIRST error immediately.
  `runPersonaStrategy` signals cancellation to in-flight siblings on that fatal path.
  Their final results still reach storage. Late callbacks cannot recreate controls or rows.
  `runPersonaStrategy` returns `null` only for "nothing to run" (a persona naming no mode) — that
  is not a failure.
- The controller captures model and thinking before their first override and restores each when
  the next persona omits it. A persona with tool restrictions uses the session's active selection
  as its baseline. Clearing the restriction restores the inherited selection. A persona's
  `preferredTools` feeds operator guidance and has no effect on the active selection or permissions.
- The completion/mutation guard keeps child-claimed success ≠ runtime-verified; the `maxChildren` cap
  refuses an oversized fan-out **visibly** (each leg past it is a failed `limit` result and `map` reports
  the items it did not run), never by silently trimming it.
- Sub-agent output is UNTRUSTED — fenced (`fenceUntrusted`) before it reaches the supervisor as a
  follow-up or tool result (prompt-injection defense).
- The broker host is `unref`'d (never keeps Pi alive) with a permanent error sink; never unlink a live
  socket; teardown is idempotent.

## Reference: the core seams

Session event monitors follow the [time and event wake contract](MONITORS.md). A pure bounded
`MonitorManager` owns command-watch lifetimes; one process adapter reuses `killProcessTree`,
and a bounded session queue delivers fenced events through the existing idle follow-up path.
They are supervisor-owned resources, cancelled on shutdown or execution-permission revocation.
They do not replace engine events, the semantic bus, or Exocom, and are not an OS authorization layer.

The stable contracts other layers build on:

- **Engine:** `AgentRunSpec` → `AgentResult` (`ok`, `output`, `structured?`, `usage`, `error?`,
  `failureKind?`, `modelUsed?`) via `StrategyEngine.run`.
- **Strategy SDK:** `agent` · `parallel` · `reduce.{aggregate,vote,judge}` · `roster.team` · `signal`
  · `limits` · `log` (see [STRATEGIES.md](STRATEGIES.md#the-strategy-sdk)).
- **Strategy:** `{ name, params?, run(input, sdk) }`. **Reducer:** the `ReducerResult` status union
  (`winner | tie | no_consensus | invalid_outputs`, dissent + invalid preserved, `usedFallback`).
- **Persona:** identity + `orchestration` grammar / `council` draft. **Bus:**
  `send`/`ask`/`reply`/`onMessage`/`participants` over logical handles (resolved to a broker name only
  when a message crosses a process).

## Deliberately deferred

- **`context: fork`** — `fresh` is the right child default; fork stays deferred (fail-fast, no silent
  downgrade).
- Blocking peer asks and hard param validation are out of scope by design — see the reasons in
  [STRATEGIES.md](STRATEGIES.md) and the comm-plane section above. Inter-session comm (the broker
  endpoint stays per-session by design) is no longer a gap: **exocom** (above) is the flat, opt-in
  plane for independently-launched instances sharing a selected scope, including explicitly joined
  peers whose actual files live in another workspace.
