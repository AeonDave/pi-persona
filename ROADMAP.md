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

**Where self-correction happens.** Track **C** runs the bounded loop: draft → critique →
revise → review again. **A** supplies evidence, **D** tests whether the changes help,
and **G** shows the operator how the loop ended. **B** concerns reuse after interruption,
**E** method choice and **F** context. None of those three is required to correct a draft.

### What we have and what is missing

The [December baseline](https://github.com/AeonDave/pi-persona/actions/runs/49014445384)
is `3007ccd9`, one change beyond 1.21.2. The table describes the **development branch**,
not the published package. [Branch CI](https://github.com/AeonDave/pi-persona/actions/runs/49386251134)
passed on Windows and Ubuntu at `21ad4371`. That run predates the Exocom lock fix in `87273004`.
Passing tests do not establish that orchestration beats plain Pi on task outcomes.

| Track | Status on this branch | Decision |
|---|---|---|
| A · Verification evidence | Worktree checks record the Git base and input/export patch hashes. Text-only proposals cannot pass verification. | Keep command success separate from artifact validity. |
| B · Incremental work | Interrupted-session comparison complete. A saved delegate is not a saved workflow. | No automatic recovery or replay. |
| C · Self-correcting orchestration | [`critic-loop`](docs/STRATEGIES.md) revises a draft against criticism. Its outcome and optional per-round defect history survive session reopen. | Keep retries bounded. Only explicit critic approval succeeds; the operator decides acceptance. |
| D · Persona Evals | [Offline controls and opt-in live comparisons](docs/EVALS.md) are available in the checkout. | Add a case for a concrete failure, not another benchmark by default. |
| E · Method choice | Second-review pilot closed. Direct work, `delegate`, `council` and `flow` remain operator-supervised. | No default recheck or automatic method, model or provider changes. |
| F · Context | [Mind continuation comparison](docs/EVALS.md#mind-and-a-short-continuation) complete. An earlier goal can go stale. | Prefer an explicit current task. No automatic task carryover. Idle compaction remains blocked. |
| G · Operator view | Intercom preserves the review separately from execution. F9 and the optional `pi-persona-flow` viewer show terminal review summaries. | No new dashboard or second archive. |

### Recovery decision · 2026-12-14

**Close the pilot; do not enable automatic recovery.** In [interrupted Pi sessions](docs/EVALS.md#interrupted-pi-sessions-decision),
all 12 final reports were correct and nine passed review. At equal accepted quality,
selective reuse saved 6.4% of tokens vs restart in two pairs and 7.2% vs prefix in
three. The supervisor accounted for 85.6% of post-stop tokens. One run used fewer tokens
but cost more at catalog prices. The bounded experiment supports checking claims and
citations separately, not adding persistent replay or treating a reviewer vote as proof.

### Delivery order and decision gates

**P0 — Complete on the development branch (A, D).**

- [Worktree verification](docs/REFERENCE.md#verifying-isolated-changes) requires an actual
  patch before and after the check. A complete worker edit must survive. If the exported
  patch differs, recheck it. An unchanged hash does not establish coverage, ignored-file
  state or environment identity. No verification is automatically reused.
- The [paired baseline](docs/EVALS.md#first-paired-run--2026-12-14) tied at 3/3 correct
  for plain Pi and direct Persona; Persona used more tokens. The [evaluation guide](docs/EVALS.md)
  records the controls, negative results, costs and limits. Offline trials check wiring,
  not model quality. Live trials require explicit opt-in and can incur charges.

**P1 — Implemented on this branch: preserve the review outcome (A, C, G).**

[Intercom](docs/REFERENCE.md#supervising-running-sub-agents--the-intercom-plane) now distinguishes an exhausted loop
from an unverified review without parsing error messages. The existing terminal
record retains `criticReview.status` and `criticReview.rounds` alongside execution
status. The [native-session regression](test/integration/terminal-results.test.ts)
covers these cases, including a stop during generator teardown:

| Case | Strategy outcome | Archived execution status |
|---|---|---|
| Explicit approval | `approved` | `done` |
| Revision requested at the limit | `exhausted` | `failed` |
| Missing critic stance | `unverified` | `failed` |
| Aborted critic | `cancelled` | `stopped` |
| Initial generator timed out before review | `unverified` (0 rounds) | `failed` |
| Operator stopped the run during that timeout | `cancelled` (0 rounds) | `stopped` |

Only the [strategy](src/orchestration/strategies/critic-loop.ts) supplies the observation.
A worker's name, prose or structured response cannot create one. Older records do not
acquire inferred verdicts. The observation survives body truncation without a new
tool, archive, model call or wake.

**P1.5 — Defect-driven self-correction (A, C, G), opt-in on this branch.**

- [`critic-loop` with `defects: true`](docs/STRATEGIES.md#defect-driven-review) tracks
  open, added, fixed and reopened IDs. Revisions target open issues; critics recheck
  the full list. An omission is not a fix. Intercom links each valid check to the
  draft and critique when the existing archive retained them.
- No new reviewer, automatic escalation call or hidden retry. The supervisor gets
  outstanding issues when the budget runs out. The [repair controls](docs/EVALS.md#two-source-recovery-experiment)
  show why identical rejected drafts do not justify stopping: a third draft succeeded.
- This is for text corrections. An exact quotation supports inspection, not proof of
  correctness. It does not replace a command check or operator acceptance.

**P2 — Recovery and Mind comparisons closed; review visibility implemented on this branch (B, F, G).**

- [Offline invalidation](docs/EVALS.md#evidence-invalidation) separated stale citations
  from changed claims. The [worker](docs/EVALS.md#pi-worker-recovery) and
  [document](docs/EVALS.md#document-recovery-with-supervisor-usage) pilots tested
  interrupted sessions, revoked grants and shared dependencies. The
  [final comparison](docs/EVALS.md#interrupted-pi-sessions-decision) supports the
  no-rollout decision above. Do not reopen this as a feature by default.
- [Context comparisons](docs/EVALS.md#context-before-supervision) and the
  [handoff stress test](docs/EVALS.md#handoff-stress-test) used explicitly labelled
  inputs. The [frozen handoff](docs/EVALS.md#frozen-handoff-check) and
  [reviewer checks](docs/EVALS.md#frozen-reviewer-check) exposed incorrect approvals,
  including one with the right citation. Keep review advisory.
- Any future checkpoint design must revalidate grants, contract, inputs, configuration
  and freshness. Unknown means recompute or ask. Respect stop; do not replay arbitrary
  JavaScript or shell effects. Reconcile uncertain external actions read-only before
  any authorized retry. A local journal cannot guarantee exactly-once publication.
- [Mind continuation](docs/EVALS.md#mind-and-a-short-continuation): at the same budget,
  adding an earlier labelled goal to the search recovered both required notes in 4/4
  stable tasks but 0/4 after a switch. Unmodified Mind got 1/4 in each, and 4/4 when
  the request repeated the current goal. Do not infer the active task from an old
  label. [Operator guidance](docs/EXPERIENCE.md#continue-a-task-with-mind) uses the existing
  Context view. No automatic carryover, transcript store, vector database or second compactor.
- `pi-persona` runs the subagent workflow (`flow`) and owns the review facts.
  **F9 → Recent reviews** shows retained critic verdicts, rounds and optional defect
  counts without needing a companion. The optional **`pi-persona-flow`** plugin is a
  read-only viewer of [telemetry](docs/TELEMETRY.md), not a workflow engine. It shows
  the same counts, never drafts, critique text, paths or result references. Intercom
  remains the place to inspect evidence. No new archive, daemon or automatic action.

**P3 — Second-review decision closed (D, E), 2026-12-15.**
The [paired study](docs/EVALS.md#should-we-pay-for-a-second-review) compared one
review, a second only after an approval, and always reviewing twice in reverse order.
On Luna, conditional rechecks put two false approvals **and two correct approvals**
on hold. On Terra they left 32/32 judgments correct but used 74.9% more tokens than
one review. No suggestion or routing change met the gate. This was one decision,
not a universal comparison of orchestration strategies.

**Future comparisons need a concrete failure or decision.** Compare direct work, delegation,
review, council, Mind and workflow variants only for a named decision. Keep held-out
cases separate from tuning. Useful controls include conflicting writes, a bug fix with
unseen tests and an external action whose reply was lost. Report false accepts and
rejections with denominators, repeatability, p50/p95 latency, human interventions,
tokens, cache use, duplicated work and total cost per correct accepted result.
Unknown cost is not free; no accepted results means the ratio is undefined. Test cache
sharing only across compatible contexts. Start with observations, then suggestions if
held-out results justify them. Never silently change provider, billing, model pins or permissions.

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

These are historical proposals from the 1.18 planning cycle, not shipped features or
part of P0–P3. The old priority labels below apply only to that cycle. The examples of
persona-based grants and output modes are **not current requirements**. Any access
profile must be selected independently of persona identity.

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
| **Permission system presets** | Operator-selected profiles, independent of bundled personas | Earlier proposal, not scheduled |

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
