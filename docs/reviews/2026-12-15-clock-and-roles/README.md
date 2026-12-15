# Adaptive Harness close-out: the clock and the roster

15 December 2026 · Windows · Pi 1.10.0 · Node 22.23.5 · development tree, not a release

**Keep the session start stable, put the elapsed reading in the existing clock
message, and keep the named worker definitions.** Use a per-call role for an
occasional specialization. A smaller roster can solve a narrow task, but cannot
preserve the shipped teams, permissions and saved model choices by itself.
No activation tool, new cache policy, automatic model switch or new role registry.

This is a **separate** study from the [first notebook](../2026-12-15-adaptive-harness/README.md).
The clock control is its final hybrid, not stock Dev. The roles test uses the new
clock throughout. The Ember diagnostic compares previous Dev with the new candidate.

## Recheck without a provider

From the repository root, with the locked development dependencies:

```sh
node docs/reviews/2026-12-15-clock-and-roles/check.mjs
node --import tsx --import ./test/setup/hermetic-env.ts docs/reviews/2026-12-15-clock-and-roles/policy.mts
```

[check.mjs](check.mjs) verifies the two archived data digests (LF), checks model and
effort, reconstructs costs and session scores from the recorded observations, and
recomputes the paired intervals. [policy.mts](policy.mts) challenges equivalence
against the **current checkout**, using the real roster, brief, grant, scheduling and
model-selection code, not a hosted model. A later policy change can change this result.

- [protocol.json](protocol.json): pre-run notes, changes, exact synthetic cases,
  prompt-generation excerpts as data, local source digests, model rates and offline
  inventory. No executable inference runner is needed to replay the accounting.
- [trials.jsonl](trials.jsonl): one session per line, in dispatch order **within**
  each series. Keys: series, index, case and arm. `log` is the ordered list of SDK
  calls, including workers. `steps` are supervisor exact matches. `saw` records the
  presence of each source line in the worker's user text, not its interpretation.
  `correct` is exact trimmed text equality. `patches` counts system messages
  **including the initial one**. `stableSys` compares the reconstructed system text
  to the preceding supervisor call. `hash` covers the tool list. Text lengths are
  UTF-16 units, not wire bytes. No private workspace, auth, model prose or generated
  delegation packet is needed in the archive. We cannot independently regrade or
  distinguish a wrong answer from an extra explanation using these booleans.

The clock comparison held 285 of 289 runtime and seed files byte-identical.
`protocol.json` records the four before/after Git blob pairs; the working tree is
not the HEAD named in it. The control was copied before the change, checked against
the source, then checked again with the candidate before and after the trials.
The source hashes identify local inputs, not a signature, public preregistration
or a complete replica of hosted inference.

## What changes at the 15-minute boundary?

Each pair used two fresh, named Dev sessions in temporary profiles. In both, set
the in-memory session header to about 14m59.6s before the first prompt. The second
prompt followed the real answer immediately. No TTL wait, provider clock override,
forced miss or paid priming. The model repeated an integer then added a small
offset. No tools needed. Ten items per route, five of each order, seeded shuffle
reversed between routes. Same 19 declarations, same physical model and low effort.
All 40 sessions gave both exact answers in two calls. Every session actually
crossed the age boundary. Only the controls emitted a new system patch.

| Route | Arm | First USD | Second USD | Both USD | Median second cached input | Median second ms |
|---|---|---:|---:|---:|---:|---:|
| OpenAI Sol 6.2 | old | 0.1662312 | 0.0128936 | 0.1791248 | 98.06% | 1,738.5 |
| | stable | 0.1657512 | 0.0110896 | 0.1768408 | 99.04% | 1,625 |
| Claude Native Sonnet 5.5 | old | 0.1462927 | 0.1211055 | 0.2673982 | 72.38% | 898.5 |
| | stable | 0.1179780 | 0.0183998 | 0.1363778 | 99.41% | 902 |

Costs are sums over ten sessions per row. Cached share = cache read / (ordinary
input + cache read + cache write). Second-call cost fell **13.99% on Sol and
84.81% on Sonnet**. Sol ordinary input went from 1,740 to 850 tokens across ten
second calls; Sonnet cache writes from 43,669 to 890. Do not equate fewer writes
with a similar reduction in total tokens. Both arms include the effects of wording
and placement. These data do not isolate the effect of any single token.

- Sol first reads matched in all ten pairs (nine zero/zero). Sonnet matched in nine
  (11,453 tokens each); the other pair started at zero vs 11,453. On matched first
  read counts, the **two-call** changes were −1.28% (Sol) and −43.15% (Sonnet);
  Sonnet second calls alone still changed by −84.81%. Matching counts does not
  guarantee identical cache contents, TTL or routing.
- The pre-run check required no quality loss or extra call, median second read
  fraction no lower, and a nonpositive upper endpoint on the mean paired second
  cost difference. Both routes met it. Central 90% bootstrap intervals in USD per
  pair, stable minus old: Sol [−0.00018043, −0.00018037], Sonnet
  [−0.01027155, −0.01026961]. Resample ten whole pairs with replacement 20,000
  times; seed 20261215, nearest ranks. The exact bootstrap implementation was
  chosen at analysis. The tiny intervals reflect repeated nearly identical inputs,
  not uncertainty over future users, providers or models.
- This is a **boundary probe**, not a 15-minute session or a general savings
  estimate. No within-bucket live control, long pause, tool history, real coding
  task or model comprehension test for age. Interleaved requests may share cache.
  There is no consistent latency win. [SDK tests](../../../test/integration/codemode-persona.test.ts)
  check the clock text and unchanged projection; [compaction and reopen](../../../test/integration/supervisor-continuity-sdk.test.ts)
  check the same start with fresh age even without the timer tool. A clock message
  may itself be summarized; the next run produces a new one.

Offline Dev: 12,861 system + 29,539 tool units = 42,400 vs the previous hybrid's
42,501, not a new 8% reduction. The gain at the boundary is mainly about reuse,
not deleting much text. See [inventory](../../REFERENCE.md#fixed-context-cost).

## Does the supervisor need ten definitions?

The ten clipped worker lines take 1,325 units; the teams line takes 248. Removing
only agent descriptions saves 932 (2.20% of the fixed Dev request) but also removes
selection clues. Replacing the worker bodies with 10,000 characters each changes
the supervisor brief by **zero**. Only the chosen worker gets its body. The
one-worker synthetic profile lowered the first request by 1,442 units and hid
six teams whose original members were no longer available.

**Operational counterexamples.** In the [stock teams](../../../teams.yaml), only
`build` has all members if just `operator` remains. Dev's `repair` and MAGI's
default panel both lose members. This is a property of the installed configuration,
not an intrinsic requirement of voting. A new roster could use one agent several
times, as `review` already does. But a role on `operator` does not match a grant
for `reviewer`, inherit its saved assignment or trigger the named `verifier`
scheduling check under Dev. A `reviewer` with a one-off role still falls back to
the saved agent assignment if it has no role-specific one. A `role` is not a
migration for saved conversations. No experiment here removed these safeguards.

**Behavioral probe.** Rotate the order of three arms within each case and route.
The supervisor reads two lines, sends them to one worker with explicit `tools: []`,
answers in the requested format and revisits a changed requirement without tools.
The specialist was `reviewer` or `scout`; the other arms required generating a
role for the stock `operator` or for the only installed, neutral `operator`.
The last changes the worker body, discovery and available teams, not just the
number of definitions. A case requires the exact three supervisor answers, the
exact worker answer, both source lines, the prescribed calls and no rejection.
All **36** sessions launched one worker; both lines reached all 36. No pre-launch
rejections. Launch, supervisor accuracy and full acceptance are different measures.

**Scoring defect.** On Ember the original `empty-label` first key was bare
`guest`, not the required JSON string `"guest"`. Excluded that triplet without
rerunning it. Before Sol and Sonnet, corrected only the key. K2 also leaves the
domain of falsy non-string values unclear: zero is a counterexample to the
intended string-only reading. Report the **three common cases** across all routes
instead of treating K2 as authoritative. This common-set analysis was specified
in the amendment, not the original plan. All nine excluded sessions and their
costs remain in the archive. Their stored scores are observations, not corrections.

| Three common cases × three routes | Supervisor exact / 9 | Worker exact / 9 | Both / 9 | Tokens | All attempts USD | USD / accepted |
|---|---:|---:|---:|---:|---:|---:|
| Named specialist | 8 | 3 | 3 | 578,934 | 0.175408 | 0.05847 |
| Stock operator + generated role | 7 | 5 | 4 | 583,696 | 0.198407 | 0.04960 |
| Neutral single worker + generated role | 8 | 5 | 5 | 555,717 | 0.175184 | 0.03504 |

| Route | Specialist | Operator | Neutral |
|---|---:|---:|---:|
| Sol 6.2 | 0/3 | 1/3 | 1/3 |
| Sonnet 5.5 | 0/3 | 1/3 | 1/3 |
| Ember (paid) | 3/3 | 2/3 | 3/3 |

Total spend includes failed cases in each comparison; zero accepted means the
per-accepted ratio is undefined. All 12 attempts per arm, **including** the
excluded triplets, cost $0.239032 / $0.290804 / $0.233485 respectively. In the
common set, the generated roles themselves took 1,603 / 1,285 units. First-call
spend was $0.081025 / $0.092529 / $0.085152; worker spend was $0.024257 /
$0.030201 / $0.017048. First reads differed. The neutral arm's total spend
was within 0.13% of specialist spend on those tasks. Its lower observed cost per
acceptance hinges on two more exact outcomes. One item per cell, differing task
instructions, different prices and no blind semantic grading make this insufficient
to rank models, remove individual agents, establish equivalence or justify a new
default. Nor does it show that every shipped definition is necessary.

## Diagnostic, design advice and accounting

In a separate, instrumented repeat of the original Ember Q7/R3 scenario, the
guard kept its exact allowlist. It now distinguishes stage, tool, nesting, target,
task size/type, tool list, unexpected fields and runtime refusal. All four calls
used the six brief fields and empty tools. Four workers, four accepted sessions,
24 requests, $0.014139216. Q7 first reads matched at zero; R3 did not. The
candidate also contains the restored Intercom hint. **No reproduction, not a
diagnosis** of the earlier missing field. Do not backfill the old series.

Before the comparisons, Fable 5.2 used the previous hybrid to delegate once to
Sonnet 5.5 (medium effort, no worker tools). It favored durable policy identities,
dynamic lenses and moving elapsed time. It challenged the premise that earlier
price variation by itself diagnosed a cache miss. This was elicited advice about
provided alternatives, not an independent experiment or a scored win.

The six measured series used 320 SDK calls (40 worker calls), 3,529,555 reported
tokens and **$1.537201436**. The design exercise adds 3 calls, 41,839 tokens
and **$0.3075048**. Each record has usage. Rates are USD per million for ordinary
input, output, cache reads and writes. These are **catalog estimates**, not bills
or subscription quota usage. They exclude the prior study, ordinary development,
smokes and other reviewers. No provider retries were requested by the harness;
SDK dispatches cannot measure internal provider work. Trials used temporary
profiles, strict TLS and no fallback. No personal settings were changed.
