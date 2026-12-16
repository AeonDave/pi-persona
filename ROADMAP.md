# Roadmap

The December 2026 development cycle is closed to new features. No automatic replay,
model routing or mandatory second review is scheduled. Development checks are not a
release approval. See the [changelog](CHANGELOG.md) for what changed.

## Release qualification

- Check the final revision on Windows and Ubuntu, including cancellation during isolated
  verification. Windows alone does not cover the two platform exclusions.
- Run the live wake and package qualification steps in [AGENTS.md](AGENTS.md) on the
  release candidate. Keep operator acceptance separate from a passing command.
- Persona must continue to work without Mind. With Mind loaded, check current-owner
  selection, saved worker continuity and isolation of the internal review worker.

## Reopen only on new evidence

- **Verification.** [Command and export status](docs/REFERENCE.md#verifying-isolated-changes)
  and [Git snapshot comparison](docs/REFERENCE.md#check-a-historical-export) cover a
  specific artifact, not general source dependencies. Before extending that boundary,
  demonstrate a real investigation where changing one source invalidates some conclusions
  but not others. [Selective reuse](docs/EVALS.md#evidence-invalidation) has not justified
  automatic recovery. Never replay arbitrary scripts or shell effects.
- **Long sessions.** [Storage warnings](docs/REFERENCE.md#data-retention-and-cleanup)
  are advisory. Investigate incorrect or missing warnings before changing quotas. Do not
  evict saved work to make a launch succeed.
- **Cost and quality.** The [engineering comparison](docs/EVALS.md#engineering-comparison-direct-work-or-a-separate-reader)
  found no quality advantage for delegation on three small problems. Change defaults
  only with harder paired tasks, like grants, complete usage and independent scoring.
  Count all attempts per accepted result, including supervision and failures. The
  [stopping smoke](docs/EVALS.md#when-to-stop-after-delegation) is not evidence for a
  mandatory second round. Revisit if current evidence is ignored or changed inputs go unchecked.
- **Memory.** Do not infer the active task from an old objective. Before automating
  cross-scope corrections, show that the supervisor actually inspects all affected
  records, preserves valid local exceptions and asks about ambiguous intent.
- **Host gate.** [Native idle compaction](docs/ARCHITECTURE.md#supervisor-continuity-and-the-idle-compaction-gate)
  remains disabled. Overlapping manual compaction can corrupt controller cleanup on Pi
  1.10.0 ([reproduction](https://github.com/earendil-works/pi/issues/7738#issuecomment-6436968518)).
  Require a qualified upstream fix and the documented admission checks. No settings bypass
  or parallel compactor.
