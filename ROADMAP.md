# Roadmap

Open work as of 2026-12-16. The [changelog](CHANGELOG.md) covers implementation;
[Persona Evals](docs/EVALS.md) records completed experiments, including the
[adaptive harness](docs/EVALS.md#adaptive-harness-screen) and
[clock and worker definitions](docs/EVALS.md#clock-and-worker-definitions).
Development results are not release approval.

## Reliability and operator control

1. **Separate command success from export verification.** The
   [verification receipt](docs/REFERENCE.md#verifying-isolated-changes) already records the
   base and both patch hashes. If the command passed but changed the patch, make
   **export needs recheck** unambiguous in the structured result, compact view and reopened
   report. Test a generated file and a rewrite of one of two edits. Keep the patch; do not
   rerun the command automatically.
2. **Warn about exhausted storage before launch.** Check
   [report storage and worker continuation](docs/REFERENCE.md#data-retention-and-cleanup)
   independently. A completed worker can deliver its reply without saving either. Test each
   limit alone, together and after reopen. Report what actually persisted at settlement;
   do not promise a slot, evict saved work or raise limits blindly.
3. **Qualify a release candidate on Windows and Ubuntu.** The Windows development checks
   do not cover the two platform exclusions. Exercise cancellation during verification and
   the isolated worktree path on the same revision, with explicit approval for live inference.
   Run the package and wake checks in [AGENTS.md](AGENTS.md) before release.

## Evidence freshness without replay

The acceptance scenario is still open: interrupt an investigation, resume it, change one
source, and show which conclusions and checks are stale, which work remains valid, and
what was saved. A saved delegate is not a saved workflow.

Start with an operator comparing a Git export with its receipt. Distinguish **same snapshot**,
**changed** and **unknown**. A missing receipt or incomparable checkout cannot turn green.
Matching bytes say nothing about coverage, permissions or environment. Then test
[explicit source dependencies](docs/EVALS.md#evidence-invalidation): change a citation
without changing the claim, then the claim without changing its ID. Reuse work only when
independence is established. Revalidate grants and contracts; reconcile uncertain effects
read-only before any authorized retry. Never replay arbitrary scripts or shell effects.

## What would justify another change?

- **Cost and quality.** Compare like grants, provider, model, effort, budget and tasks.
  Count all attempts per accepted result, including supervision, retries and failures.
  Separate cold and warm runs, report latency and false verdicts, and keep missing usage
  unknown. Smaller declarations are not evidence of better task outcomes. Revisit delegation
  defaults only with paired evidence on real edits and reviews, not tool-free prompts.
- **Memory.** Persona works without Mind. With Mind loaded, test changed tasks and
  [short continuations](docs/EVALS.md#mind-and-a-short-continuation). Before automating
  cross-scope corrections, independently check that the supervisor inspects the affected
  records, preserves valid local exceptions and asks about ambiguous intent. A lexical
  match, a recent objective or a reviewer's confidence is not authorization.
- **Boundaries.** No automatic recovery, provider changes, extra reviewer or raw supervisor
  transcript inheritance. Keep access policy independent of persona identity. Earlier
  integration proposals are not scheduled; the previous list is in Git at `046d6504`.

## Host gate

[Native idle compaction](docs/ARCHITECTURE.md#supervisor-continuity-and-the-idle-compaction-gate)
remains disabled. Overlapping manual compaction can corrupt controller cleanup on Pi 1.10.0
([reproduction](https://github.com/earendil-works/pi/issues/7738#issuecomment-6436968518)).
Require a qualified upstream fix and the documented admission checks. No settings bypass,
parallel compactor or custom summary experiment is authorized by this roadmap.
