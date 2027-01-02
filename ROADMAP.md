# Quality roadmap after Persona 3.2 and Mind 2.1

**Goal:** deliver more correct, verified outcomes on everyday and development work than the previous Persona release, plain Pi and the tested alternatives. Spend less for equivalent work where the evidence supports it. This is a plan, not a feature list or a release claim.

The [current benchmarks](docs/BENCHMARK.md) do not establish general superiority. One [confirmed result](docs/BENCHMARK.md#long-reading-jobs-can-it-finish--2027-01-02) is narrow: on a long reading job with Terra, Dev finished 16 of 16 sessions and plain Pi 9. Pi with its example subagents also finished all 16, so the gain belongs to delegation. The [trial record](scripts/lib/field-study.json) covers the reviewed pre-release patch, not a published tarball. On the eight new tasks per model the candidate left 29 correct artifacts in 32 attempts, but only 23 closed without an error or refusal. The release had 27 and 24 respectively. These totals locate a gap, not its cause. Mind was not in those trials.

**Tool setup:** [check the actual loadout](docs/REFERENCE.md#native-ossearch-tools) before
comparing runs. Record implicit versus explicit defaults, codemode exposure and any accepted
`/doctor fix` change. A configuration suggestion is not evidence that a tool was enabled or
that task quality improved.

## 1. Separate harness errors from product errors

**Owner:** evaluation. The [closure audit](docs/EVALS.md#field-closure-audit) reconciles all 538 attempts without changing the historical record. The [offline fixtures](test/integration/field-closure.test.ts) distinguish failed, stale and current checks. All five correct but unclosed candidate files on new tasks had numeric timeout refusals. The values were not logged. That establishes the stopping point, not what the host would have done.

**Completed for this discrepancy.** In [140 synthetic proposals](docs/BENCHMARK.md#timeout-proposals), disclosing the evaluator's limit or allowing omission eliminated Luna's observed refusals. The [checkout adapter](scripts/lib/field-check.ts) discloses the limit without changing authorization and separates proposals, execution, delivery and final bytes. Use the [offline checks](docs/BENCHMARK.md#check-the-numbers) before any new funded comparison. End-to-end closure improvement remains unmeasured. No historical rescoring, native Bash change or general Persona instruction.

## 2. Make consequential mistakes reproducible

**Controls complete; no intervention selected.** The [paired controls](docs/BENCHMARK.md#decision-boundaries) include a loss on Terra, not a demonstrated cause. Preserve these as known regressions, not a holdout. The [SDK fixtures](test/integration/field-closure.test.ts), [worker return](test/integration/goal-wake-sdk.test.ts) and [worktree checks](test/integration/worktree-verification.test.ts) distinguish a correct change from current verification after a partial edit, denial, later mutation or cancellation.

Reopen a specific failure only with a reproducible mechanism. Compare one reversible change against the unchanged build. Reject an increase in false approvals, loss of a valid result or extra authority. Do not encode task rules in the system prompt.

## 3. Find when supervision and memory earn their cost

**Two diagnostic panels complete.** [Supervision and memory](docs/BENCHMARK.md#supervision-and-memory) separates 160 file trials from 25 lifecycle projections and 200 isolated answers. Explicit help gained four clean outcomes over direct work, but only one over specialists, and took longer. The current memory rule survived every tested transition and the replaced value stayed absent.

**[Three follow-ups](docs/BENCHMARK.md#focused-follow-ups).** Rejected shorter `delegate` help: the same structural schema cost fewer input tokens but four pairs failed only with the shorter wording. On new work, one scout and direct each passed 20/24. Three scout attempts stopped before an answer. Make the literal file grant visible to each worker in any new comparison. Splitting independent work overlapped requests but was slower than direct in all eight cases. Keep delegation optional.

There were fewer wrong-subject answers with the more explicit wording. All five discordant pairs put that wording first. Cross both orders on the same subjects and model, including distractors and valid corrections, before changing presentation or retrieval. Protect owner boundaries. These isolated answers do not measure whole-session Mind effectiveness.

## 4. Decide on fresh evidence

**Owner:** independent verification. Freeze a new holdout, versions, tool grants, provider routes, request/time/spend limits and a paired decision rule before seeing answers. A new paid study needs its own budget. Include long multi-module work and operator feedback with consent; synthetic examples are not operator acceptance.

- [ ] Test what supervision adds beyond delegation: work in which workers fail, stall or need correction, with a shell available, against Pi with its example subagents.
- [ ] Explain why Dev sometimes starts read-only workers one at a time on long jobs. A [parallel-first wording](docs/BENCHMARK.md#a-faster-launch-rule-rejected) did not help; reproduce the behavior before another change.
- [ ] Compare the exact proposed and released artifacts with plain Pi, the actual Oppi extension and a named independent harness. Rotate order within model and task. Blind two reviewers to system and model for subjective outputs and retain disagreement.
- [ ] Report first-pass and eventual success, false approvals, denied actions, time, interventions and all-attempt cost per verified result. Count interruptions and missing pairs. Never pool repeated tasks across models to manufacture significance.
- [ ] Require a predeclared paired quality win on each primary model with no safety loss before claiming superiority over that comparator. Otherwise report the trade-off or uncertainty. Do not mistake a tie for equivalence.

**Release boundary:** technical stability follows the [release checks](AGENTS.md#commands), not a leaderboard position. No new tool, mandatory reviewer, delegation quota, automatic router, broader prompt or changed memory policy is authorized by this roadmap. Record results in the benchmark document, keep methods and historical results in the evaluation record, and retire completed items rather than duplicating the design contracts.
