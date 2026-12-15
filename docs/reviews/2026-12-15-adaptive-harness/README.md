# Adaptive Harness: research notebook, 15 December 2026

**Question.** Can a local Pi supervisor carry less context without losing the ability
to delegate, control a worker or produce the right result? Separate the size of a
declaration, the cost of a session, and the correctness of a delivered artifact.

**Decision.** Keep compact guidance and availability-based declarations on the
development branch. Do not require a separate activation call. In the engineering
screen the compact candidate used fewer tokens in all eight pairs that passed on
both sides. Only three of those pairs had a lower catalog cost. A later handoff
failed a fixture check. Neither general quality equivalence nor lower spend is
established. This is a retrospective lab record, not a preregistration or a release.

## What “installed agents” means

An agent is a **worker definition** such as [scout](../../../agents/scout.md).
It is not a running process, an LLM installation, or a provider subscription.
A [persona](../../../personas/dev.md) sets the supervisor's role. Both are Markdown
files with a frontmatter `name`; `persona: true` distinguishes a persona from a worker.

The [catalog](../../../src/extension.ts) reads `<agentDir>/persona/agents/`
(normally `~/.pi/agent/persona/agents/`), a trusted workspace's `.pi/agents/`,
then configured extra directories. The [loader](../../../src/loader.ts) resolves
overrides by name, skips invalid definitions and omits persona/worker name collisions.
Bundled examples are a seed source, not a live layer. `/doctor` lists the loaded
definitions; `/persona seed` copies missing defaults and reloads them. Use
`/persona reload` after editing definitions. A fresh profile can have zero workers.

The candidate tests the **whole loaded worker catalog**, not the number of running
jobs, provider availability, or the targets permitted to a particular persona.
With zero definitions it omits the model-facing `delegate` and `council` schemas
without changing Pi's active tool set or grants. Intercom history and non-worker
Flow calls remain usable. Once workers are loaded, no helper call is needed.
[SDK regression](../../../test/integration/adaptive-loadout.test.ts).
The empty-catalog percentage is not a saving for an idle but fully configured Dev.

## Evidence map

| File | What is recoverable |
|---|---|
| [trials.jsonl](trials.jsonl) | All 63 planned live cells, including four never started. Request-level observations for 59 attempted cells. |
| [fixtures.json](fixtures.json) | Reconstructed user instructions, synthetic files, keys, reference function and hidden tests. These fixtures are no longer unseen. |
| [offline.json](offline.json) | Scripted SDK batches, context measurements, cancellation controls, final inventory and Windows gate history. |
| [provenance.json](provenance.json) | SDK, runtime, route IDs, rates, revision fingerprints, frozen inputs and SHA-256 of local receipts. |
| [check.mjs](check.mjs) | Read-only arithmetic and scoring replay. No provider, network or credentials needed. |

From a checkout with the locked development dependencies:

```sh
node --import tsx docs/reviews/2026-12-15-adaptive-harness/check.mjs
```

The check compares the four data files against their SHA-256 values, verifies
planned cells, sums usage and prices, reconstructs the paired subsets and regrades
the nine generated functions in the project's [QuickJS/WASM sandbox](../../../src/flow/sandbox.ts)
with no host functions. It also checks the reference and the faulty original.
**Do not run generated answers directly in Node or a shell.** Other stages kept
scorer flags, not verbatim completions. Their replay checks accounting and
consistency, not the original text. Hashes detect drift against the recorded
inputs; they are not independent attestation of provider behavior.

## Experimental design

- Windows, Node 22.23.5, Pi SDK 1.10.0, local development branch based on
  `61d5dcf12f308a00a3000c47155b8b4f75fd0b4b`. This was not the published
  1.21.2 package. Git blob IDs in the manifests identify inputs, not commits.
  Some transient versions were never committed and may not be reconstructible.
- Real Pi sessions in disposable profiles. Live runs used stock Dev and worker
  definitions, no personal context or memories, a fixed physical model per route,
  requested effort `low`, no configured application retry or cross-provider fallback.
  The harness admitted only the specified reads, tool-free workers and, in the
  selective arm, discovery. No production repository was edited by a trial.
- Pins: OpenAI GPT-6.1 Terra, paid Meta Muse Ember through OpenRouter, and Claude
  Opus 5.5 through Claude Pro Max Native. Exact IDs, observed API families and
  catalog rates are in provenance. The request route does not establish a gateway's
  downstream backend. One attempt per cell. Models ran in separate processes;
  elapsed times are not controlled latency measurements.
- The engineering fixtures came from a separate model session without access to
  the candidate (OpenAI GPT-6 Luna). The supervisor checked the key and added four
  merge cases before inference. AI assistants helped design, implement, challenge
  and analyze the experiment. No independent human adjudication was collected.
- Static controls varied the brief and top-level tool descriptions separately.
  `both` is the earlier combined text prototype, **not** the integrated hybrid.
  The prototype assumed stock Dev and removed Flow's runnable example. The hybrid
  retained that example and a shared model-selection policy. The selective arm
  added a one-shot `lab_more` tool for council, timer, monitor and script; it left
  delegate, Flow and Intercom visible. It was never enabled in the product.

### Live stages and attrition

| Stage | Planned | Started | Passed¹ | SDK calls (worker subset) | Observed tokens | Observed catalog USD |
|---|---:|---:|---:|---:|---:|---:|
| bootstrap · excluded | 12 | 9 | 5 | 53 (6) | 572,020 | 0.237893772 |
| named · feasibility | 12 | 12 | 12 | 84 (12) | 924,445 | 0.357622238 |
| engineering · three arms | 27 | 27 | 23 | 111 (27) | 1,052,239 | 0.942616528 |
| followup · incomplete | 12 | 11 | 9 | 60 (9) | 668,095² | 0.433669524² |

¹ A pass is a fixture decision, not a release approval. Do not pool pass rates:
the stages differ in inputs, policy, control revision and eligibility.
² One failed request has no usage. Observed values are partial, not a price of zero.
The log inventory including exclusions is 308 SDK dispatches, 54 of them worker
requests, 3,216,799 observed tokens and USD 1.971802062 in observed estimates.
These counts exclude separate smoke tests, offline simulations and research assistants.

**Bootstrap → named.** Four user turns: read a ledger, select a revision, compute
a net value, delegate a product to a scout and integrate a correction. The order
of the product and ledger work varied. The first design prohibited naming while
Persona asked for it. Four attempted cells encountered the conflict. Opus reached
the eight-request ceiling on its first cell; three were not run. Preserve this
stage for diagnosis only. A second design used a native session identity and
different values. Both arms completed all six runs each, with seven SDK requests
per run. Dev used 491,714 tokens vs 432,731 for `both`; nominal USD 0.163517672
vs 0.194104566. A smaller request did not imply lower cost. The cases are related
templates, not independent samples of engineering work.

**Engineering.** Read two files. Either return a replacement JavaScript function
for a recursive preferences merge, assess four defect claims with a reviewer, or
use two independent fanout workers for the same claims. The last two tasks share
a problem and answer key. The 12 hidden examples checked output and preservation
of inputs. A separate post-hoc check found no alias on one extra nested input;
it did not change scores. Review required the exact letters `AB`, the specified
path, successful tool results and nonempty completed worker responses. The request
records show both file strings in the worker packets. This does not grade the
worker's reasoning or prove the full specification was transferred.

| Arm | Accepted / 9 | Requests | All tokens | Catalog USD | USD per accepted cell |
|---|---:|---:|---:|---:|---:|
| Previous Dev | 8 | 36 | 376,782 | 0.294030884 | 0.036754 |
| Hybrid | 8 | 36 | 350,627 | 0.298959520 | 0.037370 |
| Selective | 7 | 39 | 324,830 | 0.349626124 | 0.049947 |

For the **same route and task, both accepted**:

| Comparison | Pairs | Tokens, control → alternative | Catalog USD, control → alternative |
|---|---:|---:|---:|
| Dev → hybrid | 8 | 350,867 → 326,719 (−6.88%) | 0.292093592 → 0.297237648 (+1.76%) |
| Dev → selective | 7 | 306,984 → 258,081 (−15.93%) | 0.289926604 → 0.345502072 (+19.17%) |

Ember failed merge examples 10 and 11 in all three arms: a new nested object,
and an array replaced by an object, both with null deletions. Its selective panel
returned the correct letters but a worker ended with `toolUse` and council reported
an error. The fixture capped worker dispatches. This is a failed workflow, not
evidence that the loader caused it. Loading took an extra action; batching sometimes
absorbed that action into an existing request. The eight- and seven-pair deltas
have different denominators. They must not be used to rank the alternatives directly.

**Follow-up.** After correcting the Flow example, output-contract hint, council
authorization and headless wake guidance, each session read a two-line specification,
delegated an exact-evidence check, then reconsidered it after a rule change. The
worker had to receive both lines and return the right verdict. On the two complete
routes, Terra used 102,194 → 93,873 tokens and Opus 179,296 → 168,091. Both arms
passed both tasks on those routes. On Ember the fixture refused the hybrid delegate
call on `edge` before launch. The supervisor's correct second-turn answer did not
earn credit. The guard logged the tool, **not which field failed**. Dev passed
`edge`, then failed on `clean` without usage on its last call. Hybrid `clean` was
not run. No retry or route substitution. The final Intercom handle hint postdates
both live screens. No live comparison of that exact final wording is claimed.

### Offline controls and defects

Offline means real SDK and tools with **scripted model decisions**. The first
phase used two repeated batches of 48 sessions (1,190 faux requests in total) plus
four allowlist sessions. Earlier exploratory runs, including a rejected fixture
that found 470 skills instead of the 20 synthetic ones, were not counted. The
replacement isolated both home and the workspace's ancestor-discovery boundary.
It rejected unknown skills before inference.

- The naïve activation loader restored declarations before the first handoff but
  not the roster and brief. Nested Flow delegation failed while cold. Hiding only
  declarations preserved callability but could change the projected prefix.
  Returning the entire guide as tool output reduced the simulated supervisor input
  by 28.45% for late delegation but increased it by 11.96% for early delegation.
  The guide in a tool result is not equivalent to a system instruction.
- The cancellation comparison crossed persistence, queued steering and abort level.
  Only the original in-memory worker with queued steering made a second request
  after stop (2/2 vs 0/2 with session-level abort). Further regressions covered
  preflight, context transforms, rejected shutdown and transcript quiescence. The
  context case reached SDK stream setup, **not a remote provider**. See the
  [runtime tests](../../../test/integration/pi-1-runtime.test.ts).
- Later fixes suspended repeated naming reminders after a failed attempt and
  serialized overlapping writers in the Flow example. Windows gate 3 failed the
  Intercom routing text check. Gate 4 restored the hint and passed 3,952 of 3,954
  tests; the two Windows skips were not exercised. These are engineering checks,
  not measurements of model quality.
- Final offline checks: 34 sessions, 690 faux calls including 86 worker calls.
  For stock Dev the fixed first request fell from 46,345 to 42,501 UTF-16 units
  (−8.29%, 19 tools). With **no workers and no active persona**, 36,704 to 22,330
  (−39.16%, 19 to 17 declarations). The separate early-council comparison used
  17 supervisor calls for hybrid and 18 for selective. The latter changed the
  projected prefix once. This is not a measured cache miss.

## Reading the data

- **Unit:** one planned session per `stage × route × case × arm`. `order` is
  one-based within stage and route. Engineering rotates the three arms by task
  and route. Two-arm stages reverse order for the second task; Ember starts in
  the opposite order. The actual sequence, including stopped tails, is preserved.
- **Status:** `pass`, `reject` (failed grade or workflow), `incomplete` (aborted
  collection) or `unrun` (no attempt). `guard` is the test fixture, not a statement
  about the product's permissions. `steps` are per-turn flags, `tools` is the trace
  summary, `score` is answer quality and `execution` records process success when
  available. `answer` exists only for synthetic engineering outputs.
- **Calls:** ordered by dispatch; parallel calls may overlap. `worker` is a subset,
  not additional usage. `step` is zero-based; `stage` inside a follow-up call
  labels its phase. `saw` is a literal inclusion check; `correct` and `nonempty`
  are distinct. `elapsedMs` includes local orchestration and setup. Do not sum
  per-call durations to infer latency. Raw timestamps, personal profile details,
  credentials and transcripts are not included.
- **Cost:** sum each request's uncached input, output, cache read and cache write
  buckets at the respective per-million-token prices in provenance. No observed
  request triggered a higher tier. Include failed attempts in cost per accepted
  result. The checker withholds that ratio for the excluded stage, unrun cells,
  unknown usage or no successes. Catalog estimates are not
  invoices or units consumed on a subscription.
- **Cache:** `firstChars` is first system text plus serialized tool declarations;
  `initialRead` in the checker sums first-request cache reads, not all reads. On
  Terra, Dev began each engineering task with 6,144 cache-read tokens, hybrid with
  zero. In the follow-up the advantage changed sides. No control over other
  sessions' prefix residency. `declarations` contains counts and digests excluding
  top-level descriptions; `core` also excludes the experimental loader and its
  four optional tools. Matching hashes do not imply matching prose or decisions.
- **Offline:** `profiles` tuples are [system text, serialized tools, tool count].
  `volume` and `incremental` are sums of supervisor text, projected tool changes
  and serialized conversation content in UTF-16 units. They are not wire sizes.
  `changes` counts changes to the projected head. `pinned` compares incremental,
  additions-only and collapsed projections. Batch counts overlap in purpose;
  never add them to live totals or treat repeated cases as independent.

## Provenance and next experiment

The experiment directory was local and ignored by Git. The exported receipts are
sanitized derivatives. `localSourceSHA256` names original files relative to
`.superpowers/adaptive-harness/`; `lab/` in earlier manifests denotes that same
directory. Prefixes plus route names identify the original JSONL files. Historical
hashes do not recover missing source files. The archive is sufficient for checking
the tables and synthetic coding outputs, not bit-for-bit reconstruction of a
hosted inference run.

### Earlier evidence to keep separate

The motivating Freehand-inspired pilot used four short programming exercises,
seven configurations and three models (Astra, Sol, paid Ember). The local report
records 83 correct completions in 84 attempts, one HTTP 429 and **zero delegations**.
Its Dev arm had only read and delegate, not the stock 19 tools. Do not extrapolate
its savings or latency to long sessions. The earlier exploratory runs with disabled
TLS verification were discarded. Only the subsequent verified-TLS series belongs
in that pilot. Local source: `.superpowers/freehand/REPORT.md` including the audit
addendum; its raw runs are not part of the four stages above.

| Separate question | Evidence and scope |
|---|---|
| Is recovery worth shipping? | [Interrupted sessions](../../EVALS.md#interrupted-pi-sessions-decision) and [invalidation receipt](../2026-12-14-pi-invalidation.json). A continuation is not a resumable workflow. |
| Is the earlier goal still current? | [Mind](../2026-12-14-mind-p2.json) tested task switches. Do not infer the current goal from a single old label. |
| Can a correct citation support a wrong verdict? | [Reviewer holdout](../2026-12-14-reviewer-holdout.json) includes false approvals with correct clause IDs. |
| Does more review always help? | [Second review](../2026-12-15-second-review.json) trades false approvals for unresolved cases. No automatic recheck. |

Related work and earlier decisions: [roadmap](../../../ROADMAP.md),
[other Persona pilots](../../EVALS.md), [Freehand v2](https://arxiv.org/html/2612.02442v2),
[HarnessTax](https://arxiv.org/abs/2612.05657),
[cache and ordering pitfalls](https://arxiv.org/abs/2612.15434) and the
[pi-subagents reference](https://github.com/nicobailon/pi-subagents/tree/f8248a7d0851df3dec8313764bd0be89d261003d)
(npm 0.90.0, static inspection only). Freehand-inspired short exercises, previous
recovery and reviewer pilots, live smoke tests and independent design reviews are
separate evidence, not extra cells in these matrices.

Before making a stronger claim, record the exact guard category and field names
without argument values, test fresh and reused prefixes separately, freeze new
held-out repository tasks and a quality margin, and repeat in counterbalanced
order. Include fresh-profile and already-named sessions separately. Track missed
delegations and user interventions as well as correct answers. Do not promote a
variant on token reduction alone.
