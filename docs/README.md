# pi-persona documentation

This folder contains the long-form documentation that defines how the project is designed and run.
It follows the current checkout; consult the [changelog](../CHANGELOG.md) for the release that
introduced a behavior. An `Unreleased` entry is not yet part of a published release.

## Canonical docs

- [`ARCHITECTURE.md`](./ARCHITECTURE.md)
  - Core architecture, invariants, module boundaries, and design contracts.
- [`STRATEGIES.md`](./STRATEGIES.md)
  - Strategy SDK and built-in orchestration behavior.
- [`TELEMETRY.md`](./TELEMETRY.md)
  - Vendor-neutral observer contract, privacy boundary, persistence, and consumer conformance.
- [`EXPERIENCE.md`](./EXPERIENCE.md)
  - Choosing a persona, supervising background work, and collaborating through Exocom.
- [`COLLABORATION.md`](./COLLABORATION.md)
  - Intercom supervision, voluntary peer tasks, invitations, evidence, retention and runtime contracts.
- [`MONITORS.md`](./MONITORS.md)
  - Clock snapshots, timers, event monitors, asynchronous scripts, resource groups and retained logs.
- [`REFERENCE.md`](./REFERENCE.md)
  - Canonical Core API, configuration, environment variables, commands, and data-driven recipes.

## Quick map

- **For users / operators:** start from [README](../README.md) and [EXPERIENCE.md](./EXPERIENCE.md); use `REFERENCE.md` for configuration and recipes.
- **For contributors:** begin at `ARCHITECTURE.md`, then `REFERENCE.md` for runtime surfaces and `STRATEGIES.md` for implementation details.
- **For telemetry producers or consumers:** start with `TELEMETRY.md` and its conformance corpus.

## Research and verification records

- [Pi 1.7.0 robustness audit](https://github.com/AeonDave/pi-persona/blob/main/docs/reviews/2026-11-29-robustness-audit.md)
  covers worktree recovery, broker and Exocom failures, F9 selection, council configuration and installed-package qualification.
- [Architecture coherence review](https://github.com/AeonDave/pi-persona/blob/main/docs/reviews/2026-11-18-architecture-coherence.md)
  records independent runtime and lifecycle review, reproduced defects, retained shared boundaries
  and the decision against an unproven result-cache optimization.
- [Post-release architecture and supervision audit](https://github.com/AeonDave/pi-persona/blob/main/docs/reviews/2026-11-12-post-release-audit.md)
  reviews the changes after `v1.17.6`, their concrete value, the defects corrected and the verified scope.
- [Runtime reproductions](https://github.com/AeonDave/pi-persona/blob/main/docs/reviews/2026-10-24-runtime-reproductions.json)
  preserve the original worktree-export and unanswered-decision failure evidence.
- [`Current-host cleanup and final requalification`](https://github.com/AeonDave/pi-persona/blob/main/docs/reviews/2026-10-25-current-host-cleanup.md)
  records the 2026-10-25 snapshot and links the preceding implementation review for its distinct
  behavioral and live-run evidence. Historical reports do not qualify subsequent source changes.
- [Persona Evals](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md) compares task
  outcomes, recovery and supervisor context in a development checkout. The offline run does not measure model quality.
- After Pi compacts, Persona restores worker status and pending question IDs for the supervisor.
  The [roadmap](https://github.com/AeonDave/pi-persona/blob/main/ROADMAP.md) tracks the
  [evaluation of custom summaries](https://github.com/AeonDave/pi-persona/blob/main/docs/plans/2026-10-20-compaction-evaluation-proposal.md).
  Proactive compaction during idle is disabled on the current host. [Idle compaction availability](EXPERIENCE.md#idle-compaction-availability)

## Documentation maintenance notes

When touching this folder:

- Keep names stable (`ARCHITECTURE.md`, `STRATEGIES.md`, `REFERENCE.md`) because many docs and comments link to them directly.
- Prefer links to this folder over copying duplicate prose into code comments.
- Update both this map and inbound links when adding new authoritative docs.
- A few factual claims are machine-checked by `test/unit/docs/doc-claims.test.ts`. Know its blind
  spots before trusting it:
  - **Env names.** It collects the whole `PI_*` identifiers `src/**/*.ts` actually reads and fails
    when a documented name is not one of them, so a documented name that is merely a *prefix* of a
    real one is caught. It still never reads `scripts/`, so a variable only that tree consumes
    reads as undocumented-in-reverse: the check is one-directional (docs → source), and a source
    variable nothing documents is not flagged at all.
  - **Strategy table.** It fails when a registered strategy has anything other than exactly one row
    in the canonical table in `STRATEGIES.md` (the one headed `| Strategy | … | Params …`), or when a
    declared param is not backticked in a cell *after* the row's name. It still cannot tell whether
    the *description* of a param or its default is correct.
  - **Skip count.** It scans every `test/**/*.test.ts` for skip markers (an options-object `skip` key
    or a `.skip` shorthand), and fails unless AGENTS.md's stated word, its `skipped N` on Windows and
    its `skipped 0` elsewhere all match, every marker is gated on `process.platform === "win32"`, and
    AGENTS.md names each file carrying one. It counts markers rather than running the runner, so a
    marker on a suite of several skipped subtests would count once where the runner counts each.
- Everything else here is prose a reader has to check against the code — so state behavior precisely
  enough to be falsifiable, and cite the module that settles it.
