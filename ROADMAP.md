# Roadmap

Open work only. Closed decisions are one-line pointers to [`docs/EVALS.md`](docs/EVALS.md); shipped
behaviour lives in the canonical docs and `CHANGELOG.md`.
**Next priority: [reliability and operator control](#reliability-and-operator-control-a-c-g)**.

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
zero and an operator accepting a deliverable are three different facts. Track **C** runs the
bounded draft → critique → revise → review loop; **A** supplies evidence, **D** tests whether
changes help and **G** shows how the loop ended.

### What we have and what is missing

The table describes **unreleased work** after 1.21.2, not the published package. Passing tests do
not establish that orchestration beats plain Pi on task outcomes.

| Track | Unreleased status | Decision |
|---|---|---|
| A · Verification evidence | Worktree checks record the Git base and input/export patch hashes. Text-only proposals cannot pass verification. Open: a changed export, retention warnings and Windows/Ubuntu qualification (below). | Keep command success separate from artifact validity. |
| B, C, G · Reuse, correction, operator view | Selective reuse stays experimental; `critic-loop` outcomes survive reopen; F9 and Intercom show the review beside execution. Open: [evidence freshness](#next-innovation-evidence-freshness-without-replay-a-b-c). | No automatic recovery or replay. Keep retries bounded; only explicit critic approval succeeds. No new dashboard or second archive. |
| D · Persona Evals | [Offline baseline, recovery, reviewer and second-review instruments](docs/EVALS.md) in the checkout; closed pilots are recorded there. | Add a case for a concrete failure, not another benchmark by default. |
| E · Method choice | [Second-review pilot closed](docs/EVALS.md#should-we-pay-for-a-second-review): no default recheck or suggestion. | No automatic method, model or provider changes. |
| F · Context | [Mind continuation comparison](docs/EVALS.md#mind-and-a-short-continuation) complete. An earlier goal can go stale. | Prefer an explicit current task; Persona never infers the active task from an old label. Idle compaction remains blocked. |

### Lower the cost of a correct result

**Adaptive Harness · closed 2026-12-15 · development only, not a release approval.** Keep first-call
access to authorized tools, availability-based compact declarations, the original session start in the
system section with age in the clock message, and the named workers; the extra loader is not shipped.
Decision and figures: [adaptive harness screen](docs/EVALS.md#adaptive-harness-screen) and
[clock and worker definitions](docs/EVALS.md#clock-and-worker-definitions).

The criteria below apply to future claims of general superiority, not a request for another benchmark
cycle. [Tool definitions](docs/REFERENCE.md#fixed-context-cost) still outweigh the supervisor prompt.
Do not count removing capabilities as savings.

#### What counts as a win (D, E)

Extend [Persona Evals](docs/EVALS.md) for this decision, not as a new benchmark product.
The [tool-free pilot](docs/EVALS.md#first-paired-run--2026-12-14) cannot measure tool selection.

- **Two comparisons.** Use current `dev` versus each candidate to isolate overhead. Separately
  compare plain Pi, direct Persona, targeted read-only delegation and independent review to find
  where orchestration earns its cost. Hold model, provider, effort, budget, inputs and grants
  constant within each pair. Count actual delegations, not just available tools.
- **Real work.** Pair short edits with multi-turn bug fixes graded by hidden tests, cross-module
  refactors checked at downstream callers, and reviews with known defects and clean controls.
  Include conflicting writes, a changed source, a simulated lost acknowledgement and a task
  switch with Mind. Check the delivered state, required process and owner constraints independently.
- **Decision rule.** Freeze cases, acceptance criteria and tolerances before testing on unseen
  work. Repeat in balanced order with cold and warm caches on compatible contexts only.
  Report uncertainty and regressions by model and workload. Require a reproducible drop in
  **total cost of all attempts / correct accepted results** at equivalent quality per workload.
  Report false accepts and rejections with denominators, missed or malformed calls, retries,
  duplicate work, human interventions, p50/p95 latency, tokens and cache use. Label estimates;
  unknown cost is not zero and no accepted results means the ratio is undefined.
- **Stop conditions.** A lost capability, missed explicit request, new false green or weaker
  safeguard blocks adoption. Fewer characters or an inconclusive quality comparison is not a win.
  Keep experiments offline by default; live comparisons need explicit model and spend approval.
- **Unmeasured defaults.** Delegation overhead on short tasks (the by-hand nudge starts after three
  substantive calls and 4,000 output characters), lightest-capable-model sizing and a fan-out's single
  wake (which waits for the slowest leg) have no task evidence. Compare small local fixes with
  substantial independent tasks, and measure time to useful evidence plus total usage and supervisor
  rework, before tightening any of them. No broad prompt rewrite without task evidence.

#### Reliability and operator control (A, C, G)

- **Separate completion from acceptance.** Resolve the changed-export case before promotion:
  show **command passed · export needs recheck** in the structured result, compact view and
  reopened report when the patch changed despite a passing check. Test a generated file and a rewrite of
  one of two worker edits. Neither may look like a verified export. Keep the patch for inspection;
  never rerun a command automatically. A worker finishing is not a critic approving or a human
  accepting. Never infer a verdict from worker prose.
- **Make retention predictable.** Distinguish [report storage and worker continuation](docs/REFERENCE.md#data-retention-and-cleanup).
  Warn when either quota is already exhausted before launch and report what actually persisted
  at settlement. Test each limit independently and after reopen. Do not promise a slot, evict
  saved work, raise limits blindly or introduce another archive.
- **Qualify the candidate.** Check the same revision on Windows and Ubuntu, including cancellation
  during verification. Exercise the isolated worktree path with an explicitly authorized live drive.
  These checks and operator review need not wait for the cost experiments.

#### Next innovation: evidence freshness without replay (A, B, C)

Start with an operator checking a Git export against its existing receipt. Compare the base and
patch hashes; distinguish **same snapshot**, **changed** and **unknown**. A missing receipt or
incomparable checkout cannot turn green. Matching bytes say nothing about coverage or environment.
Only then consider [explicit source dependencies](docs/EVALS.md#evidence-invalidation): change a
citation without changing the claim, then the claim without changing its ID. Show which conclusions
and checks are affected and why. Leave unrelated work alone only when independence is established.

Choose the missing evidence, not another vote by default: a hidden test for a patch, the primary
source for a claim, a read-only status check for an uncertain external action. Compare against
repeating the same review. No automatic replay, second critic, routing change or approval.

### Closed decisions

One line each; the figures and reasons are in the linked sections.

- Worktree verification: [verifying isolated changes](docs/REFERENCE.md#verifying-isolated-changes).
  Paired baseline: [a wiring and scoring check, not a quality claim](docs/EVALS.md#first-paired-run--2026-12-14).
- Review outcome and defect-driven self-correction: [Intercom](docs/REFERENCE.md#supervising-running-sub-agents--the-intercom-plane),
  [`critic-loop` defects](docs/STRATEGIES.md#defect-driven-review) and the
  [repair controls](docs/EVALS.md#two-source-recovery-experiment). Operator view: F9 **Recent reviews**,
  with the optional `pi-persona-flow` viewer reading [telemetry](docs/TELEMETRY.md).
- Recovery: keep selective reuse experimental, no rollout; a saved delegate is not a saved workflow. [Decision](docs/EVALS.md#interrupted-pi-sessions-decision),
  [invalidation](docs/EVALS.md#evidence-invalidation), [worker](docs/EVALS.md#pi-worker-recovery) and
  [document](docs/EVALS.md#document-recovery-with-supervisor-usage) pilots.
- Context: prefer a bounded handoff only for a well-defined decision. [Decision](docs/EVALS.md#context-before-supervision),
  [handoff stress test](docs/EVALS.md#handoff-stress-test), [frozen handoff](docs/EVALS.md#frozen-handoff-check)
  and [reviewer](docs/EVALS.md#frozen-reviewer-check) checks. Keep review advisory.
- Mind: do not infer the active task from an old label.
  [Decision](docs/EVALS.md#mind-and-a-short-continuation);
  [operator guidance](docs/EXPERIENCE.md#continue-a-task-with-mind) uses the existing
  Context view. Persona adds no task inference, transcript store, vector database or second compactor.
- Second review: [no default recheck or suggestion](docs/EVALS.md#should-we-pay-for-a-second-review).
- Harness weight: the local [Freehand](https://arxiv.org/html/2612.02442v2) comparison exposed fixed
  overhead but never exercised delegation; the [adaptive harness screen](docs/EVALS.md#adaptive-harness-screen) tests real tool use.

Open design constraint: any future checkpoint design must revalidate grants, contract, inputs,
configuration and freshness. Unknown means recompute or ask. Respect stop; do not replay arbitrary
JavaScript or shell effects. Reconcile uncertain external actions read-only before any authorized
retry. A local journal cannot guarantee exactly-once publication.

### Design references, not performance promises

- Keep execution and permissions outside the prompt, and measure [outcomes, not just transcripts](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents).
  Recovering an interrupted run (see [LangGraph checkpoint recovery](https://docs.langchain.com/oss/python/langgraph/checkpointers),
  [Signalridge's journal](https://github.com/signalridge/pi-extensions/blob/210b865194ee7a902cbbe4f9db474c399009a571/packages/pi-workflows/src/journal.ts#L1-L22))
  is different from invalidating stale claims after a source changes; none is a reason to import a graph framework.
- [HarnessTax](https://arxiv.org/abs/2612.05657) and [Specialize by Subtraction](https://arxiv.org/abs/2612.08852)
  motivate measuring unused tool definitions. [Cache accounting and run order](https://arxiv.org/abs/2612.15434)
  can change the cost comparison.
- [Verifier verdicts](https://arxiv.org/abs/2612.19424) motivate testing how evidence is presented, not
  treating an explicit verdict as stronger evidence. [Read-only delegation](https://arxiv.org/abs/2612.02273),
  [parallel construction](https://arxiv.org/abs/2611.33893) and [independent review](https://arxiv.org/abs/2610.34577)
  report different cost/quality tradeoffs: test them here before changing the defaults.

---

## Excluded from the supervised-worker scope

These are decisions in force, not queued candidates:

| Idea | Decision |
|---|---|
| Bare `@name` interception | Use the explicit command and F9 controls; ordinary prompt text must not ambiguously become a worker message. |
| Raw supervisor-context inheritance | Use bounded briefs, explicit result references and successful saved-worker continuation; do not duplicate the supervisor's chat into fresh reviews. |
| Resuming failed worker transcripts | Retain reports and recoverable worktrees; a partial or failed native turn is not admitted as a resumable conversation. |
| A general external terminal-control bridge | Existing Pi UI, observer and communication contracts cover the demonstrated needs; a second lifecycle/transport has no qualified use case. |

---

## Earlier candidates and host qualification gates

Not scheduled. Full text of the three integration proposals: git history at `4d4b8875`. An access profile
must be selected independently of persona identity; naming a persona never chooses a permission policy.

| Item | Description | Priority |
|------|-------------|----------|
| **`pi-persona-policy` adapter** on `@gotgenes/pi-permission-system` | Project a persona's `permission:` block into the permission system as a per-agent override, keeping Layer 1 (tool visibility, pi-persona) and Layer 2 (per-call policy) separate. Open: config ownership versus the service accessor, where persona policy sits in `global < project < per-agent`, whether a worktree child's cwd follows its policy, and that Exocom peers load their own policy. | Earlier proposal, not scheduled |
| **RTK output modes** | `compact`, `recoverable` and `raw-evidence` through `RTK_DISABLED=1`, because compacted shell output is destructive for evidence-bearing work (debuggers, scanners, forensics). Never chosen by persona name. | Earlier proposal, not scheduled |
| **`pi-atelier` compatibility** | Coordinate the sidebar, agent tree, stall overlay and model controls without competing for its footer and sidebar slots. | Needs a fresh audit against Pi 1.x before any code |
| **Configurable `STALL_FLAG_MS`** | `PI_PERSONA_STALL_MS` env var for operators with unusual workloads | Low (1.17.1 fixes the root causes) |
| **Progress contract redesign** | Replace length-based output comparison with structured liveness states (queued/initializing/generating/executing/waiting) | Medium |
| **`context: fork`** | Child context forking (deliberately deferred per AGENTS.md) | Deferred |
| **Native idle compaction** | Authorized defaults: off, 15 minutes idle, context above 40%, one attempt per idle episode. Implementation restored behind an explicit host qualification block; settings disclose unavailability. [Policy and reopening gate](docs/ARCHITECTURE.md#supervisor-continuity-and-the-idle-compaction-gate) | Activation blocked: overlapping manual compaction corrupts controller cleanup (Pi 1.4.0 through 1.10.0) ([reproduction and tested fix](https://github.com/earendil-works/pi/issues/7738#issuecomment-6436968518)). No environment or saved-setting bypass; unlock only after supported-host qualification |
| **Compaction outcome evaluation** | Open proposal, not authorized: on synthetic versioned tasks (at least 12 trace families, 3 repeats, 2 model families, 3-5 successive compactions) compare native timing, an earlier native threshold, the supervisor checkpoint and a structured summary one variable at a time. Hard acceptance: zero constraint violations and zero lost or duplicate control deliveries, exact native-path equivalence in host tests, no task-success regression within a model family. Cover TUI, RPC, JSON and print, Mind reinjection without memory writes, Flow compaction events, optimizer coexistence, changed requirements, superseded plans, a worker finishing during summarization, uncollected reports, Exocom obligations, model/auth failures, mode switches and resume, mixed Italian/English input and worker-output injection. Never falsify a model's declared context window to force a cut point. Non-goals: successor sessions, an extra model request per turn, durable-memory writes during compaction, an adaptive router or a vector database. The supervisor checkpoint is implemented; [pilot result](docs/EVALS.md#compaction-and-a-corrected-convention). | Comparative evaluation and custom summaries await separate authorization |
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
