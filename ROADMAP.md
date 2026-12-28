# Quality roadmap after Persona 3.2 and Mind 2.1

**Goal:** deliver more correct, verified outcomes on everyday and development work than the previous Persona release, plain Pi and the tested alternatives. Spend less for equivalent work where the evidence supports it. This is a plan, not a feature list or a release claim.

The [current benchmarks](docs/BENCHMARK.md) do not establish superiority. The [trial record](scripts/lib/field-study.json) covers the reviewed pre-release patch, not a published tarball. On the eight new tasks per model the candidate left 29 correct artifacts in 32 attempts, but only 23 closed without an error or refusal. The release had 27 and 24 respectively. These totals locate a gap, not its cause. Mind was not in those trials.

## 1. Separate harness errors from product errors — first

**Owner:** evaluation. Start with the [existing accounting checks](test/unit/field-study.test.ts) and [protocol](docs/EVALS.md#outcome-evaluation-protocol). Keep the original results immutable.

- [ ] Reconcile every non-clean case by arm: identified task error, unverified artifact, host validation, evaluator refusal, transport failure or exhausted budget. Record unknowns rather than guessing missing arguments.
- [ ] Replay omitted, null, valid and disallowed timeouts and early checks with missing files through the actual SDK. Verify both the tool result and the next provider-visible context. Never send local paths or loosen the command allowlist.
- [ ] Publish a small, offline reproducible fixture set before commissioning new inference. Preserve the same outcome, permissions, environment and limits across arms; disclose any unavailable capability.

**Exit:** each attempt has one terminal disposition, with artifact correctness, evidence, recovery and spend recorded separately. No false acceptance of a failed or stale check; no penalty for a host-valid omission. If the discrepancy belongs only to the evaluator, fix the evaluator and stop there.

## 2. Make consequential mistakes reproducible

**Owner:** Persona supervision and Dev verification. Start after step 1. Use the existing [supervisor trials](scripts/supervisor-work.ts), [worktree checks](test/integration/worktree-verification.test.ts) and [target checks](test/integration/target-sdk.test.ts) where applicable.

- [ ] Test close boundaries, conflicting approvals and precedence with paired positive and negative controls. Include an 11-minute change against a 12-minute minimum, a valid exact boundary, a tie and a case that requires withholding approval. These known examples are regression checks, never the holdout.
- [ ] Test the final tree after a partial edit, a rejected check, a later mutation, cancellation and a worker return. Separate a correct change from evidence that the final change was verified. Preserve valid earlier work; never imply that a refused operation ran.
- [ ] Compare one narrow, reversible intervention at a time against the unchanged build. Attribute failures to Persona only after reproducing the mechanism; do not encode task-specific rules in the system prompt.

**Exit:** pass the focused regressions and existing permission, ownership and recovery checks. Reject any intervention that increases false approvals, loses a valid result or grants an extra action. Keep the unchanged build if the evidence is inconclusive.

## 3. Find when supervision and memory earn their cost

**Owners:** Persona and [Mind](https://github.com/AeonDave/pi-persona-mind). Run the two comparisons separately after step 1.

- [ ] Match direct work, neutral supervision, the appropriate specialist and explicit help on short tasks, dependency chains, independent modules and second judgments. Include the cost of failed legs, repeated checks and human intervention. Preserve optional standalone naming and autonomous delegation.
- [ ] With the same task and model, compare no reference, a relevant rule, unrelated facts, a superseded value and a dated historical objective. Repeat after a persona switch, compaction, resume and a worker wake during `/target`. Check what reached the model and whether it changed the outcome.

**Exit:** no cross-owner disclosure, unintended persistent write, stale objective treated as an assignment or relaxed saved-worker contract. Accept a costlier approach only for a demonstrated quality or latency benefit. Do not narrow injection solely because unrelated facts were visible.

## 4. Decide on fresh evidence

**Owner:** independent verification. Freeze a new holdout, versions, tool grants, provider routes, request/time/spend limits and a paired decision rule before seeing answers. A new paid study needs its own budget. Include long multi-module work and operator feedback with consent; synthetic examples are not operator acceptance.

- [ ] Compare the exact proposed and released artifacts with plain Pi, the actual Oppi extension and a named independent harness. Rotate order within model and task. Blind two reviewers to system and model for subjective outputs and retain disagreement.
- [ ] Report first-pass and eventual success, false approvals, denied actions, time, interventions and all-attempt cost per verified result. Count interruptions and missing pairs. Never pool repeated tasks across models to manufacture significance.
- [ ] Require a predeclared paired quality win on each primary model with no safety loss before claiming superiority over that comparator. Otherwise report the trade-off or uncertainty. Do not mistake a tie for equivalence.

**Release boundary:** technical stability follows the [release checks](AGENTS.md#commands), not a leaderboard position. No new tool, mandatory reviewer, delegation quota, automatic router, broader prompt or changed memory policy is authorized by this roadmap. Record results in the benchmark document, keep methods and historical results in the evaluation record, and retire completed items rather than duplicating the design contracts.
