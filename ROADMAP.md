# Roadmap

Tracked milestones and integration plans for `@aeondave/pi-persona`.
Items marked **🔒** are committed; **🔍** need design/research; **💡** are candidates.

---

## Evidence-driven, self-correcting orchestration

**Direction · 2026-12-14 · Pi 1.10.** Keep Pi simple to use. The goal is local, interactive,
transparent supervision across providers. **Do not turn this project into a collection of features.**
Require a reproducible failure or a measurable improvement before adding runtime machinery.
Prefer removing a step, reusing an existing record or improving one decision to adding a tool.

> Start a multi-agent investigation. Interrupt it, resume it, then change one source.
> Persona shows which conclusions went stale, which checks need repeating, what is still
> valid and how much work was saved. The final result comes with current evidence.

This is the acceptance scenario, **not a capability we ship today**. The demonstration is
about doing less work safely, not launching fifty agents. A run finishing, a command exiting
zero and an operator accepting a deliverable are three different facts.

### What we have and what is missing

The [December review baseline](https://github.com/AeonDave/pi-persona/actions/runs/49014445384)
is commit `3007ccd9`, one change beyond 1.21.2. The runtime tests passed on Windows and Ubuntu.
Those tests do not establish that orchestration beats plain Pi on task outcomes.

| Track | In place | Next decision |
|---|---|---|
| A · Verification evidence | Isolated Git changes, runtime command observations, session-owned result references. A text-only patch could pass a check on the unchanged checkout. | Which exact artifact was present at the check? What invalidates that evidence? |
| B · Incremental work | Strategies, programmable `flow`, saved successful delegates, retained worktrees and report retrieval. | Continuing a worker is not resuming a workflow. Can a changed input invalidate only its dependents? |
| C · Repair loops | Bounded `critic-loop`, explicit approval, last reviewed draft and unresolved critique, retry guards. | Did a revision close defects or just consume another round? |
| D · Persona Evals | Unit, integration and live smoke tests, plus a paired [compaction pilot](docs/plans/2026-10-20-compaction-evaluation-proposal.md). | Which method delivers correct results at the lowest total cost, including failed attempts? |
| E · Method choice | Direct work, delegate, council and flow, with model and provider pins. | When does an extra worker actually help? |
| F · Context | Pi owns compaction. Persona restores a bounded supervisor snapshot. Mind selects scoped references and handoffs. | After a correction and a short “continue”, does the final artifact follow the current constraint? |
| G · Operator view | F9, Intercom, Exocom and the optional Flow telemetry dashboard. | Can the operator see why a result needs attention without reading the whole transcript? |

### Recovery decision · 2026-12-14

**Close the pilot; do not enable automatic recovery.** In [interrupted Pi sessions](docs/EVALS.md#interrupted-pi-sessions-decision),
all 12 final reports were correct and nine passed review. At equal accepted quality,
selective reuse saved 6.4% of tokens vs restart in two pairs and 7.2% vs prefix in
three. The supervisor accounted for 85.6% of post-stop tokens. One run used fewer tokens
but cost more at catalog prices. The bounded experiment supports checking claims and
citations separately, not adding persistent replay or treating a reviewer vote as proof.

### Delivery order and decision gates

**P0 — Fix the false green and establish a baseline (A, D).** Current development slice:

- [Worktree verification](docs/REFERENCE.md#verifying-isolated-changes) needs an actual patch
  before and after the check. Preserve a proposed patch without applying it. Neither prose nor
  files created solely by the check can replace the missing edit. Keep unverified proposals usable.
- [Persona Evals](docs/EVALS.md) starts with one versioned investigation: original evidence,
  a superseding source and insufficient evidence. Compare plain Pi with direct Persona using
  the same model, task and limits. Offline controls test the scorer and wiring, not model quality.
  Live trials require explicit opt-in and can incur charges. The [first run](docs/EVALS.md)
  tied on quality (3/3 each); Persona used more tokens. Publish losses as well as wins.
- Grow the corpus from failures: bug fixes with held-out tests, review with known false positives,
  contradictory sources, incorrect approvals, compaction, interrupted branches, conflicting writes
  and a simulated external action whose reply was lost. Keep held-out cases separate from tuning.

**P1 — Tie evidence to an artifact before reusing anything (A, C).**

- First slice: pin the Git base and compare input and exported patch SHA-256 values in the existing
  verification report. Surface changes even in a short result listing. This compares snapshots,
  not coverage, ignored files or environment. No automatic reuse follows from matching hashes.
- Implemented in `critic-loop`: [structured review outcomes](docs/STRATEGIES.md) distinguish
  approval, exhaustion, cancellation and an unverified result. This is not operator acceptance.
- Next: preserve which check, inputs and reviewer informed a
  decision. Distinguish accepted, needs revision, blocked, exhausted, unverified and stale only
  where the producer can establish the distinction. Never infer approval from text markers.
- [Offline repair controls](docs/EVALS.md) track open, added, fixed and reopened findings.
  Two identical rejected drafts were followed by a valid third draft in a controlled trial.
  Do not auto-stop on repeated text. Test stronger evidence or a supervisor decision before
  adopting a progress rule. Keep explicit approval and cancellation. No mandatory LLM judge.

**P2 — Demonstrate selective recovery (B, F, G), conditional on P1 and measurements.**

1. [Two-source pilot](docs/EVALS.md#evidence-invalidation): five offline trials from one
   interrupted checkpoint distinguish a stale citation from a changed answer under the
   same ID. All 15 reports were correct. Restart, prefix and selective took 20, 17 and
   14 post-stop steps respectively, with fresh synthesis and review every time. These
   are fixture steps, not token savings. The pilot crosses a process boundary, checks
   missing, duplicate and damaged evidence and models revoked access. It does not resume
   a Pi session.
   [Worker pilot](docs/EVALS.md#pi-worker-recovery): a separate SDK trial aborted a supervisor
   turn and forked its saved session. Revoking Pi read or delegation access in separate forks
   prevented worker dispatch. Across three live source conditions all nine reports were correct.
   Selective beat prefix only when the first record changed. Including setup, worker token use
   then dropped from 4,203 to 3,509. The supervisor was scripted.
   [Document pilot](docs/EVALS.md#document-recovery-with-supervisor-usage): two models,
   four changes including a shared dependency, 24 correct drafts, 22 accepted, no stale
   reuse in 14 reused findings. Planning and synthesis used 86% of post-stop tokens.
   [Context pilot](docs/EVALS.md#context-before-supervision): on matched inputs, a bounded
   evidence handoff and a manual Pi summary both retained a corrected user rule. The handoff
   used fewer tokens without a summary call. All 24 reports were correct; eight were rejected
   by the reviewer. Keep this experiment out of normal sessions.
   [Handoff stress test](docs/EVALS.md#handoff-stress-test): later defaults must not erase
   a sealed-item exception. A missing record triggered one host read; a missing or denied
   original blocked work. Model-authored citations and a prompt revision produced false
   approvals. Binding the source revision in code instead gave eight correct decisions on
   the two refined cases. The short packet used 62.6% fewer tokens including review.
   [Frozen check](docs/EVALS.md#frozen-handoff-check): eight correct decisions on
   two new cases, only five accepted. One reviewer approved three incorrect alternatives,
   including two with full history.
   [Reviewer reliability](docs/EVALS.md#reviewer-reliability): both models approved the
   same wrong answer in a solo review. After clarifying citation syntax, all 48 cited
   verdicts were correct, but two relied on the wrong rule.
   [Frozen reviewer check](docs/EVALS.md#frozen-reviewer-check): on four new cases,
   Terra scored 48/48 and Luna 46/48. Luna approved the right color with the wrong
   citation and the wrong color with the right citation. Keep review advisory.
   The [session comparison](docs/EVALS.md#interrupted-pi-sessions-decision) closes this
   experiment. No automatic filtering or persistence on this evidence.
2. **Outside this pilot:** inspectable saved workflows and bounded, session-owned checkpoints for
   explicit dependencies. Revalidate grants, contract, inputs, configuration and freshness.
   Unknown means recompute or ask, not trust. Do not replay arbitrary JavaScript or shell effects.
   Respect user stop. Reconcile uncertain external actions read-only before any authorized retry.
   A local journal cannot guarantee exactly-once publication.
3. Compare Mind's current retrieval with a compact active-task reference at equal budget. Score
   missed constraints, wrong recalls and compliance in the output, including negation and corrections.
   Do not add a transcript store, vector database or second compactor without evidence.
4. Show stale conclusions, dependencies, verification status, required decisions and saved work
   through existing F9 and Flow surfaces. Persona owns execution facts, Mind owns knowledge,
   Flow projects [privacy-preserving telemetry](docs/TELEMETRY.md). No raw prompts, paths,
   commands or worker output in telemetry. No new daemon or dashboard as source of truth.

**P3 — Choose less work (D, E).** Compare direct, read-only delegation, independent review,
council, Mind and workflow variants on paired tasks. Vary one factor at a time. Report false
accepts and false rejections with denominators, errors, repeatability, p50/p95 latency, human
interventions, tokens, cache use, duplicated work and total cost per correct accepted result.
Unknown cost is not free; no accepted results means the ratio is undefined. Test cache sharing
only across compatible contexts. Start with observations, then suggestions if held-out results
justify them. Never silently change provider, billing, model pins or permissions.

### Design references, not performance promises

- [Harness, loops and graphs](https://x.com/thedelost/status/2130631025994629299) and
  [Agent Layers](https://www.agentlayers.site/) frame the problem. Keep execution and permissions
  outside the prompt, and measure [outcomes, not just transcripts](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents).
- Compare [Claude Code workflows](https://code.claude.com/docs/en/workflows) and
  [Signalridge's journal](https://github.com/signalridge/pi-extensions/blob/210b865194ee7a902cbbe4f9db474c399009a571/packages/pi-workflows/src/journal.ts#L1-L22)
  with [LangGraph checkpoint recovery](https://docs.langchain.com/oss/python/langgraph/checkpointers).
  Recovering an interrupted run is different from invalidating stale claims after a source changes.
  [Execution lineage](https://arxiv.org/abs/2605.06365) and [Assay](https://arxiv.org/abs/2609.36170)
  are precedents, not a reason to import a graph framework.
- [Read-only delegation](https://arxiv.org/abs/2612.02273), [parallel construction](https://arxiv.org/abs/2611.33893)
  and [independent review](https://arxiv.org/abs/2610.34577) report different cost/quality tradeoffs.
  Test them here before changing the defaults. Prefer existing strategies and supervisor controls.

---

## Current supervised-worker scope

The supervised-worker baseline includes structured F9 conversations, direct `/agents send` routing,
clearer active delegation guidance, recursive output contracts and optional command verification
before worktree export. These extend the existing engine, communication and result-storage seams.

The following are excluded from this scope, not queued candidates:

| Idea | Decision |
|---|---|
| Bare `@name` interception | Use the explicit command and F9 controls; ordinary prompt text must not ambiguously become a worker message. |
| Raw supervisor-context inheritance | Use bounded briefs, explicit result references and successful saved-worker continuation; do not duplicate the supervisor's chat into fresh reviews. |
| Resuming failed worker transcripts | Retain reports and recoverable worktrees; a partial or failed native turn is not admitted as a resumable conversation. |
| A general external terminal-control bridge | Existing Pi UI, observer and communication contracts cover the demonstrated needs; a second lifecycle/transport has no qualified use case. |

---

## Historical priority 0 — Essential supervised-work package

**Status: implemented and locally verified (2026-10-25).** This package was the first
implementation priority, ahead of companion integrations. Release state is tracked in the changelog
and package metadata.

Keep the existing supervised-session architecture and address concrete correctness and usability
problems, without importing a persistent daemon, script runtime, scheduler or default context fork.

Evidence: [runtime reproductions](docs/reviews/2026-10-24-runtime-reproductions.json) ·
[essential-package verification](docs/reviews/2026-10-25-essential-package-verification.md) ·
[current-host cleanup and final requalification](docs/reviews/2026-10-25-current-host-cleanup.md).

| Order | Deliverable | Acceptance gate | Status |
|---|---|---|---|
| 1 | Stable worktree export baseline | Real Git fixture reconstructs committed, uncommitted and new-file changes from the pinned initial commit; main checkout untouched | Verified |
| 2 | Unanswered decisions never imply approval | Explicit answered/unavailable/timed-out/cancelled outcomes; no synthetic permission and no headless deadlock | Verified |
| 3 | Per-leg thinking/effort | Typed per-run/agent/roster selection; both engines preserve precedence and report unsupported/observed levels honestly | Verified |
| 4 | Bounded durable terminal results | Session-owned results survive reload; bounded/paged retrieval, no respawn or duplicate completion | Verified |
| 5 | Installed-package qualification | Clean-profile tarball checks on Pi 1.4.0 from registry and installed host; both engines and shutdown, no runtime provider network | Verified |
| 6 — after 1–5 | Intercom/Exocom collaboration follow-through | Voluntary generation-bound tasks, atomic pickup/claims, optional expiring offers, bounded evidence, progress and self-reported presence on existing planes; real two-session smoke | Implemented and verified |

All six outcomes are implemented. The review records the regression-first evidence, final suite,
installed-package qualification, live communication checks and their limits. The package retained
the supervised-session architecture without adding a daemon, scheduler or default context fork.

---

## 1.17.1 — Unified settings and stall-detection fixes

**Status: released.**

This patch also adds the unified `/persona-settings` panel and canonical preferences/model store
for Persona and the loaded Mind/Flow companions. Native compaction remains unchanged.
The requested patch increment is an explicit exception to the feature/minor guidance below.

Three structural defects in the async stall-detection subsystem cause false positives
and wasted model context:

| Fix | Summary |
|-----|---------|
| **Tool-output liveness** | `applyEvent()` now processes `tool_execution_update` — bash liveness resets the stall clock without polluting transcript/output. |
| **Queued-run exemption** | Runs waiting for semaphore admission carry `queued: true` and no `lastAdvanceAt`; `PeekWatcher` ignores them until `markAdmitted()`. |
| **Operator-only stall routing** | Interactive stalls → durable operator entry only (no model wake). Headless → at most one model wake per run lifetime. |

Files: `stream.ts`, `async.ts`, `inproc.ts`, `child.ts`, `adapter.ts`, `sdk.ts`,
`extension.ts`, `delegate-tool.ts` + docs + 14 test additions.

---

## Earlier integration plans — permission integration & companion ecosystem

These are proposals from the 1.18 planning cycle, not a list of shipped features or part of P0–P3.
Operator-selected policy stays independent of persona identity; the examples below are design notes.

### 🔒 1. `pi-persona-policy` adapter — `@gotgenes/pi-permission-system` integration

**Priority: after the Priority 0 essential package.** The permission system is the natural enforcement complement to
pi-persona's capability/visibility layer.

#### The two-layer model (already documented by the permission system)

```
┌───────────────────────────────────────────────────┐
│ Layer 1 — Visibility (pi-persona)                 │
│ Which tools are registered/active before the      │
│ agent session starts. EffectiveCapabilities gate.  │
├───────────────────────────────────────────────────┤
│ Layer 2 — Policy (pi-permission-system)           │
│ allow / ask / deny on every tool call, bash       │
│ command, MCP op, path, skill, special operation.  │
└───────────────────────────────────────────────────┘
```

pi-persona already controls Layer 1 (tool visibility via `EffectiveCapabilities`,
`canCallTool`, `canDelegateTo`, glob-based allow/deny in frontmatter). The permission
system controls Layer 2 (per-invocation enforcement with `allow`/`ask`/`deny`, bash
command patterns, path protection through symlinks, MCP gating, fail-closed on
unparseable commands).

#### What `pi-persona-policy` must do

| Responsibility | Detail |
|----------------|--------|
| **Persona → policy projection** | Read the active persona's `permission:` frontmatter block and project it into the permission system's config format at session activation. |
| **Per-agent policy in children** | Forward persona-scoped policy to in-process children via `getPermissionsService(sessionId)` and to child-process children via `PI_SUBAGENT_PARENT_SESSION`. |
| **Tool visibility + policy composition** | pi-persona's `tools:` frontmatter controls visibility (Layer 1); `permission:` controls enforcement (Layer 2). Both compose: a tool not in `tools:` is invisible; a visible tool can still be `deny`/`ask` by policy. |
| **Council/strategy policy** | Strategy children (magi, council-rounds, etc.) inherit the persona's policy unless the roster member overrides it. |
| **MCP allowlist** | `permission.mcp` gates which MCP servers/tools a persona can invoke. |
| **Sandbox/network profile** | Per-persona sandbox and network constraints, mapped to permission system surfaces. |

#### Frontmatter design (persona `.md` files)

```yaml
permission:
  "*": ask                    # universal fallback
  read: allow
  grep: allow
  find: allow
  write: deny
  edit: deny
  bash:
    "*": ask
    "git status*": allow
    "git diff*": allow
    "git log*": allow
    "rm -rf *": deny
    "git push --force*": deny
  mcp:
    "*": deny
  external_directory:
    "*": deny
```

#### Operator-selected policy profiles

Scope, authorization and operational limits belong to the operator, project and permission layer,
not to a bundled persona's identity. Any future read-only, worktree-write or isolated-execution
profile must be explicitly selected independently of persona names; choosing `planner`, `researcher`
or another specialization must not silently choose an access policy. Personas describe default
methods and deliverables, while the permission system enforces the actual grants.

#### Integration surface with the permission system

- **Service accessor**: `Symbol.for("@gotgenes/pi-permission-system:session-services")` →
  `getPermissionsService(sessionId)` — synchronous, type-safe, per-session.
- **Event bus**: `permissions:ready` broadcast at `session_start` and first `before_agent_start`.
- **Child forwarding**: in-process children query their own session's service; child-process
  children inherit via `PI_SUBAGENT_PARENT_SESSION` env var. `ask`-state forwarding
  bubbles to parent UI with scoped grants (per-child or whole-session).
- **No required peer dependency**: dynamic `import()` + `Symbol.for()` — graceful no-op
  when the permission system is not installed.

#### Design questions to resolve (🔍)

1. **Config ownership**: should `pi-persona-policy` write a transient
   `.pi/extensions/pi-permission-system/config.json` on persona switch, or inject
   policy programmatically via the service accessor?
2. **Override precedence**: the permission system already does
   `global < project < per-agent frontmatter`. Where does persona-level policy sit?
   Proposal: persona `permission:` is a per-agent override applied to children; the
   supervisor's own policy is the project/global config.
3. **Worktree isolation**: worktree children run in a separate cwd. Does the permission
   system's project-scoped config follow the worktree, or does the parent's policy
   propagate via session forwarding?
4. **Exocom peers**: exocom participants are independent top-level Pi instances. Policy
   cannot be forwarded cross-process; each peer loads its own config. Document this
   boundary explicitly.

---

### 🔍 2. RTK output-policy modes

`pi-skill-optimizer`'s RTK companion rewrites shell output before archival. This is
correct for compact development but destructive for evidence-bearing workloads.

#### Problem

RTK reduces output **before** `pi-skill-optimizer` can archive the original. The
archived output is the transformed version, not the raw evidence. This is dangerous for:
debugger output, crash/sanitizer reports, `objdump`/`readelf`/`dumpbin`, scanner/fuzzer
results, network logs, forensic artifacts, and any output a finding depends on.

#### Proposed output modes

| Mode | Behavior |
|------|----------|
| `compact` | RTK active + optimizer reduction (default for routine dev) |
| `recoverable` | RTK disabled, optimizer archives raw output with a retrieval handle |
| `raw-evidence` | No rewriting, no automatic reduction |

#### Per-persona defaults

| Profile | Mode |
|---------|------|
| Development (implementer, planner) | `compact` |
| Complex build/test | `recoverable` |
| Cyber, RE, exploit, forensics (red-lab, researcher) | `raw-evidence` |

#### Implementation

- Persona frontmatter: `output_policy: compact | recoverable | raw-evidence`
- Runtime: export `RTK_DISABLED=1` for `recoverable`/`raw-evidence` modes
- pi-skill-optimizer integration: respect the mode via its existing configuration hooks

---

### 💡 3. `pi-atelier` compatibility study

[`pi-atelier`](https://github.com/michaelmjhhhh/pi-atelier) (291 ⭐, v41+, Pi ≥1.0.0)
provides session visibility, live activity, workspace context, subagent cost curves,
and an extensible sidebar.

#### Integration opportunity

| Surface | Detail |
|---------|--------|
| **Persona status panel** | Show active persona, council config, permission profile in the sidebar |
| **Agent tree integration** | pi-atelier renders subagent costs; pi-persona renders the agent tree. Coordinate without conflict. |
| **Stall/progress overlay** | Atelier's activity panel could surface pi-persona's stall entries and queued-run state |
| **Model/thinking controls** | Atelier offers model and thinking-level controls; pi-persona offers `/persona models`. Avoid overlap. |

#### Constraints

- pi-atelier owns the footer and sidebar UI slots; pi-persona must not compete for them
- Both extensions register `session_start` / `before_agent_start` hooks — ordering matters
- Atelier's subagent cost tracking reads accounting events that pi-persona also emits
- Previous compatibility study was for Pi 0.99; needs re-evaluation against Pi ≥1.0.0 APIs

#### Status

Needs a fresh compatibility audit against current pi-atelier and Pi 1.x host APIs.
No code changes planned until the audit completes.

---

## Earlier candidates and host qualification gates

| Item | Description | Priority |
|------|-------------|----------|
| **Configurable `STALL_FLAG_MS`** | `PI_PERSONA_STALL_MS` env var for operators with unusual workloads | Low (1.17.1 fixes the root causes) |
| **Progress contract redesign** | Replace length-based output comparison with structured liveness states (queued/initializing/generating/executing/waiting) | Medium |
| **`context: fork`** | Child context forking (deliberately deferred per AGENTS.md) | Deferred |
| **Native idle compaction** | Authorized defaults: off, 15 minutes idle, context above 40%, one attempt per idle episode. Implementation restored behind an explicit host qualification block; settings disclose unavailability. [Policy and admission checks](docs/plans/2026-10-20-compaction-evaluation-proposal.md#authorized-idle-timing-and-failed-admission-gate) | Activation blocked: overlapping manual compaction corrupts controller cleanup (Pi 1.4.0 through 1.10.0) ([reproduction and tested fix](https://github.com/earendil-works/pi/issues/7738#issuecomment-6436968518)). No environment or saved-setting bypass; unlock only after supported-host qualification |
| **Compaction outcome evaluation** | The supervisor checkpoint is implemented. The [open proposal](docs/plans/2026-10-20-compaction-evaluation-proposal.md) describes how to compare task outcomes and costs after repeated compactions. | Comparative evaluation and custom summaries await separate authorization |
| **Token-budget alerting** | Operator-visible warning when a child approaches its token budget | Low |
| **Permission system built-in presets** | Ship `permission:` blocks in bundled persona seed files | Blocked on `pi-persona-policy` |

---

## Versioning

- Patch (`x.y.z+1`): bugfixes, doc updates, no new features
- Minor (`x.y+1.0`): new features, new integrations, backward-compatible
- The project follows [Keep a Changelog](https://keepachangelog.com/) in `CHANGELOG.md`
- Host policy: qualify the latest stable Pi together with plugin updates (currently 1.10.0); do not maintain historical-host compatibility branches.
- Node.js floor: ≥ 22.19

## References

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — design contract
- [`docs/STRATEGIES.md`](docs/STRATEGIES.md) — orchestration layer
- [`@gotgenes/pi-permission-system`](https://github.com/gotgenes/pi-packages/tree/main/packages/pi-permission-system) — permission enforcement extension
- [`pi-atelier`](https://github.com/michaelmjhhhh/pi-atelier) — status/sidebar extension
