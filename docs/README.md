# pi-persona documentation

Start with [everyday workflows](EXPERIENCE.md) or look up a [command](REFERENCE.md#commands-flags-and-environment).
These pages describe the checkout. Check the [changelog](../CHANGELOG.md) for what your
installed version includes.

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

- **For users / operators:** start with the [README](../README.md) and [everyday workflows](EXPERIENCE.md).
  [Choose how to continue](EXPERIENCE.md#choose-how-to-continue) or [review a handoff](REFERENCE.md#handoff-to-a-fresh-session).
- **For contributors:** begin at `ARCHITECTURE.md`, then `REFERENCE.md` for runtime surfaces and `STRATEGIES.md` for implementation details.
- **For telemetry producers or consumers:** start with `TELEMETRY.md` and its conformance corpus.

## Current benchmarks

- [Professional, everyday and Dev outcomes](BENCHMARK.md): real-model comparisons
  with 3.1.1, Pi, Oppi and a configured tool loop. Includes blind Italian review,
  the evaluator correction and separate counts for correct files and clean completion.

## Development records (checkout only, not in the npm package)

- [Quality roadmap](https://github.com/AeonDave/pi-persona/blob/main/ROADMAP.md): priorities and acceptance checks for the next cycle.
- [Persona Evals](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md): the paired, recovery,
  project workflow and reviewer checks. [Post-release comparisons](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#post-release-comparisons)
  report quality, time and catalog cost per accepted result, including where plain Pi won. Run `npm run evals -- --workflows`
  for scripted project pairs, or `npm run evals -- --challenges` for multi-source and
  skill-choice cases. Offline checks do not measure model quality.
- [Supervision outcomes and decision criteria](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#supervisor-outcome-review--2026-12-28):
  measured trade-offs, open limits and when to revisit them. [Release checks](../AGENTS.md#commands).
- After Pi compacts, Persona restores worker status and pending question IDs for the supervisor.
  Proactive idle compaction is disabled on the current host
  ([gate and reopening checks](ARCHITECTURE.md#supervisor-continuity-and-the-idle-compaction-gate),
  [user view](EXPERIENCE.md#idle-compaction-availability)).
- Keep the current campaign in `BENCHMARK.md`. Archive earlier studies, methods and limits in `EVALS.md`. Selected study data
  under `scripts/lib/` have offline accounting checks. Temporary environments and raw
  development logs are not part of the checkout or the npm package.

## Documentation maintenance notes

When touching this folder:

- Keep names stable (`ARCHITECTURE.md`, `STRATEGIES.md`, `REFERENCE.md`) because many docs and comments link to them directly.
- Prefer links to this folder over copying duplicate prose into code comments.
- Update both this map and inbound links when adding new authoritative docs.
- Do not add dated review files under `docs/`; keep current measurements in `BENCHMARK.md`, historical decisions in `EVALS.md` and behavior in the contract.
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
