# Roadmap

The December 2026 orchestration study is closed. No automatic replay,
model routing or mandatory second review is scheduled. Development checks are not a
release approval. See the [changelog](CHANGELOG.md) for what changed.

## Release qualification

- Check the release revision
  on Windows and Ubuntu, including cancellation during isolated verification. The
  Windows suite skips two process-signal cases; the Ubuntu suite must run both.
- Run the live wake and package qualification steps in [AGENTS.md](AGENTS.md) on the
  release candidate. Keep operator acceptance separate from a passing command.
- Persona must continue to work without Mind. With Mind loaded, check current-owner
  selection, saved worker continuity and isolation of the internal review worker.

## Target mode: evaluation before expansion

Keep [`/target`](docs/REFERENCE.md#target-mode) experimental. In the 48-attempt Astra comparison
the revised mode preserved exact answers, but no model requested a reassessment. The apparent
advantage depended on whether the scorer accepted two equivalent UTC spellings. Prefer ordinary
Dev for routine work. See the [comparison](docs/EVALS.md#target-mode-does-an-extra-round-help).

The [merge checks](docs/EVALS.md#merge-checks-diagnostics-and-reassessment) cover competing log
diagnostics and explicitly requested recovery, not spontaneous use. Keep the same allowance.
Reconsider expansion only with independent longer tasks that show spontaneous recovery without
unwanted actions, stale evidence or a higher total cost per usable result without compensating
benefit. Track the host's late follow-up ordering after a terminating tool. No larger allowance,
mandatory judge or automatic replay on restart.

## Reopen only on new evidence

- **Verification.** [Command and export status](docs/REFERENCE.md#verifying-isolated-changes)
  and [Git snapshot comparison](docs/REFERENCE.md#check-a-historical-export) cover a
  specific artifact, not general source dependencies. Before extending that boundary,
  demonstrate a real investigation where changing one source invalidates some conclusions
  but not others. [Selective reuse](docs/EVALS.md#evidence-invalidation) has not justified
  automatic recovery. Never replay arbitrary scripts or shell effects.
- **Long sessions.** [`/handoff`](docs/REFERENCE.md#handoff-to-a-fresh-session) is an
  operator choice, not a compaction policy. [Transfer checks](docs/EVALS.md#operator-handoff)
  cover timeline sampling, copy-all in review, model and effort retention, and persona restrictions.
  Check whether longer briefs actually let a new session reuse earlier decisions and avoid repeating
  failed work, not just whether the excerpts contain more facts. A reviewed [separate Pi window](docs/REFERENCE.md#independent-pi-windows)
  remains optional. Next, check external terminals with a Herdr source and a different
  workspace. Record manual corrections. Before automating transfer, compare against
  native compaction on real follow-up
  tasks with distant constraints and changed evidence. Count drafting, review and rework.
  [Storage warnings](docs/REFERENCE.md#data-retention-and-cleanup)
  are advisory. Investigate incorrect or missing warnings before changing quotas. Do not
  evict saved work to make a launch succeed.
- **Simplicity, quality, time and cost.** Use the [outcome evaluation protocol](docs/EVALS.md#outcome-evaluation-protocol)
  before changing defaults. [Post-release comparisons](docs/EVALS.md#post-release-comparisons)
  show why to keep the direct baseline: fewer misses can reduce cost per accepted result
  without reducing total spend. Add a step only if a simpler path leaves a material gap.
  The [engineering comparison](docs/EVALS.md#engineering-comparison-direct-work-or-a-separate-reader)
  found no quality advantage for delegation on three small problems. Revisit with harder paired
  tasks, matched permissions, independent scoring, end-to-end timing and complete usage. The
  [stopping smoke](docs/EVALS.md#when-to-stop-after-delegation) is not evidence for a
  mandatory second round. The [four-arm screen](docs/EVALS.md#matched-project-screen--2026-12-17)
  did not justify a longer shared prompt. Keep the current profiles. A decision to change them
  needs new tasks where project versions, dependency structure or requested output matter.
  [Independent ledgers](docs/EVALS.md#independent-ledgers--2026-12-17) did not justify
  automatic fan-out. Reopen on longer tasks where workers can inspect disjoint subsystems,
  with the same hidden acceptance checks and full coordination time on both sides.
  For a preference claim compare blinded, equivalent tasks with actual operators, including
  time to a usable result and corrections. Do not equate first text with useful progress.
  The [codemode comparison](docs/EVALS.md#codemode-when-does-a-script-pay-for-itself)
  supports task-specific guidance for Dev only. Require new paired evidence on realistic
  toolsets before generalizing to other profiles or model families.
- **Skill fit and supervision.** Keep the [project challenges](docs/EVALS.md#linked-project-challenges)
  and [catalog control](docs/EVALS.md#skill-optimizer-confirmation--2026-12-17) separate.
  To revisit selection, reproduce an actual wrong load or missed procedure with sanitized
  inputs. A wrong first search result alone is insufficient. Keep the six-field brief;
  the [shortening experiment](docs/EVALS.md#lean-delegation-and-operator-feedback--2026-12-17)
  lost an answer. Don't claim a faster handoff from fewer schema bytes.
- **Memory.** Do not infer the active task from an old objective. Before automating
  cross-scope corrections, show that the supervisor actually inspects all affected
  records, preserves valid local exceptions and asks about ambiguous intent.
- **Host gate.** [Native idle compaction](docs/ARCHITECTURE.md#supervisor-continuity-and-the-idle-compaction-gate)
  remains disabled. Overlapping manual compaction can corrupt controller cleanup on Pi
  1.12.0 ([reproduction](https://github.com/earendil-works/pi/issues/7738#issuecomment-6436968518)).
  Require a qualified upstream fix and the documented admission checks. No settings bypass
  or parallel compactor.
