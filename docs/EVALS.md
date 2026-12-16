# Persona Evals

These checkout-only evaluations are small, versioned local investigations that never run in normal Pi
sessions. The [paired pilot](#run-the-paired-model-pilot) compares plain Pi with direct Persona; each later
section records a closed pilot as its question, measure, table, decision and limit. Git history keeps
their removed receipts and harnesses: the 2026-12-14 handoff, document, worker and recovery harnesses last
exist at commit `7dfe8ce9`; the 2026-12-14 reviewer, Mind and invalidation receipts and the two 2026-12-15
notebooks (adaptive harness; clock and roles) at `4d4b8875`.

## Run the paired model pilot

From the repository root with its locked development dependencies and Node ≥ 22.19. Every mode is offline
unless `--model` is given, which makes real, billable calls.

```sh
npm run evals                    # paired baseline smoke (faux provider)
npm run evals -- --recovery      # two-source recovery experiment
npm run evals -- --review        # reviewer reliability; add --model for live calls
node --import tsx scripts/second-review.ts   # replay the second-review study

# Focused hermetic tests:
node --import tsx --import ./test/setup/hermetic-env.ts --test test/unit/persona-evals.test.ts
```

The default is an **offline wiring smoke**, not a model-quality result. It runs actual Pi 1.10 SDK sessions and the actual Persona extension, but a local faux provider supplies canned correct answers to both arms. Labeled scorer controls run separately and report false accepts and false rejections, including a formerly correct answer made stale by a revision, a wrong citation, and a blocked answer containing the correct line. No credentials or external inference are needed.

To opt into **real, potentially billable calls**, configure the provider's normal environment credential and supply an exact `provider/id` from Pi's **bundled physical chat model catalog**. For example, with `OPENAI_API_KEY` set:

```sh
npm run evals -- --model openai/gpt-6.1-terra
```

To use an existing Pi login instead, pass its `auth.json` explicitly for a bundled provider you signed in to:

```sh
npm run evals -- --model openai/gpt-6.1-terra --auth-file "/absolute/path/to/auth.json"
```

`--auth-file` is only valid with `--model`. Pi uses that file in place and may refresh and persist OAuth tokens there. Pass only a trusted credential file. The pilot never discovers a login or loads the rest of the operator profile, custom model catalogs, provider extensions, or virtual models. A missing model or failed request is recorded, never switched to another model. The same model is pinned for both arms. There is at most one SDK model dispatch per trial (three cases × two arms, six total); automatic retry, cache warming, and compaction are off. Each request asks for no deferred inference or cache retention, caps output at 256 tokens or the model limit if lower, and has a 60-second timeout. These are SDK controls, not guarantees about provider-side work or charges.

### First paired run · 2026-12-14

On Windows with Node 22.23.5, Pi 1.10.0 and `openai/gpt-6.1-terra`, the live pilot accepted
all three answers in each arm (one request per case, no execution errors). Plain Pi used 1,675
total tokens and Persona direct used 3,178. Estimated costs per correct answer were $0.000594
and $0.001095 respectively. Both got the revisions right. These short tasks show the cost of
extra context, not a reason to route all tasks one way. No workers ran in either arm.

## What the report means

- **Fixture `observatory-locker-v1`:** decide whether the red key is stored in locker 7. The original packet supports it, a newer record in the second packet contradicts it, and the third packet alone is insufficient. Every trial starts fresh in a temporary profile with an in-memory conversation. Both arms get the same task and source packet for each case. Plain Pi has no extension; Persona direct loads the real extension with a small evidence-focused persona. Both advertise no tools. The runner checks the actual SDK request for the task, tool absence, and the expected presence/absence of the persona instruction.
- **Quality:** a local exact scorer accepts the current verdict and citation, tolerating only outer whitespace. A completed bad, empty, or blocked/refusal answer is `rejected`; setup, timeout, provider, or incomplete-response failures are `error`, not quality results. The report lists each trial's arm, case, SDK dispatch count, answer/verdict or error, and observed data. `mode: live` means a model was requested, not that any dispatch succeeded. Exit `0` means all trials accepted and controls agreed; `2` means one or more quality rejections only; `1` means an execution, argument, or scorer-control error.
- **Cost:** `estimatedUsd` is Pi's catalog-priced token estimate, not the bill. Per arm, `usdPerCorrectAccepted` divides **all** trial cost (including rejected answers and execution errors) by correct accepted trials. If any attempted request has missing, zero-filled, or unpriced usage, the arm total and ratio are `null`; no correct accepted trials also means a `null` ratio. Only a live trial known not to reach SDK dispatch has zero inference cost. Synthetic offline trials report `null` cost, not a live estimate.

Three cases with fixed ordering and one sample per arm are a pipeline and scoring check, not a benchmark or evidence that Persona is better. The constrained format penalizes otherwise reasonable prose; the live comparison measures this particular Persona configuration, not all personas. Order, provider variance, and provider caching can affect results. Bump the fixture ID when the source packets, question, answer contract, or ground truth change.

## Engineering comparison: direct work or a separate reader?

**Decision, 2026-12-16:** keep direct work available. No mandatory delegation, second
reader or automatic model routing. On these three small tasks the extra work cost more
without improving the observed answer. This is not a verdict on complex repositories.

A bounded live screen used Pi 1.10.0, Node 22 on Windows and
`claude-pro-max-native/claude-sonnet-5-5` at low effort in disposable profiles. Cases
were authored separately and frozen before inference (fixture SHA-256
`53223d4ad9469ccdd3f64b8475bcad6157548eb26e4d8a5680bf6ae36457761d`). One attempt
per cell, arm order rotated across cases. No Mind, MCP, shell, retries or compaction.
All arms could read the fixture; edits had native write/edit for the named files. The
Persona arms also had delegate; the direct arm was asked not to use it. These were
restricted grants, not the full stock Dev catalog.

- Repair an asynchronous memoizer: failed loads must be retryable without losing
  concurrency or caching of successful undefined results.
- Convert a pricing API to integer basis points and update both callers while preserving
  cent rounding, quantities and shipping behavior.
- Review five competing event-window implementations; report the two defective ones in
  a sorted JSON array. Include both boundaries and exclude future events.

The first two required actual edits passing separate hidden assertions in an isolated
QuickJS VM. Initial versions and single-file reversions failed; reference edits passed.
The review required the exact array. Separately require the requested process: no
disallowed calls, an actual read-only scout first or an independent reader after the
supervisor's edits/analysis where requested. Both delegated arms completed all three
worker runs. This assessed timing and access, not the quality of each worker's reasoning.

| Arm | Accepted | SDK calls (worker) | Total tokens | Catalog USD / accepted | Elapsed seconds by case |
|---|---:|---:|---:|---:|---|
| Plain Pi | 3/3 | 8 (0) | 18,195 | 0.01376 | 5.89 / 6.82 / 1.58 |
| Direct Dev | 3/3 | 8 (0) | 64,786 | 0.03059 | 7.07 / 6.42 / 2.01 |
| Dev + scout | 3/3 | 17 (6) | 116,237 | 0.05092 | 16.16 / 15.71 / 11.52 |
| Dev + reviewer | 3/3 | 16 (6) | 105,203 | 0.04561 | 13.59 / 16.58 / 8.94 |

All 49 assistant calls, including 12 worker calls: 304,421 observed tokens, $0.42261
at catalog prices, not an invoice. No double-counting of nested tool usage. Elapsed time
covers the foreground prompt, not setup or offline grading. Cache state was not controlled.
A single model and three saturated synthetic problems establish neither equivalence nor
when delegation pays for itself. The [frozen inputs and observations](../scripts/lib/engineering-study.json)
are checked by [offline accounting tests](../test/unit/engineering-study.test.ts), not a rerun
of live inference or independent verification of the discarded patches. The separate Mind
trial in the data compared two audit prompts: both inspected the branch before moving a fact
on only one of two tasks. Its costs are not part of the table. Reopen the delegation question
only with new, discriminating work and independent scoring.

### When to stop after delegation

A 2026-12-16 development smoke on Pi 1.10.0 used `scripts/drive.ts`, Multiagent, the in-process
engine and Sonnet 5.5 at low effort for both roles. Each case had an isolated profile, synthetic
read-only files and one attempt. In the last two cases the request required an independent
read covering the final revision. The fixture published a manifest only after the first scout
returned. No target round count was given to the model. The harness allowed up to two launches
and checked successful worker reads, revision order and the exact answer, not just worker claims.

| Case | Scout reads by revision | Model calls including workers | Answer |
|---|---|---:|---|
| Read one record directly | None | 3 | Correct |
| Manifest confirms revision 17 | 17 | 6 | Correct |
| Fixture replaces 17 with 18 before publishing the manifest | 17, 18 | 9 | Correct |

This tests a stopping decision under explicit requirements, not spontaneous delegation
frequency, relative quality or improvement over a previous release. Headless results are inline.
The separate [interactive regression](../test/integration/ready-batches-sdk.test.ts) uses
scripted local models and real SDK events. It tests timing, collection and fallback delivery,
not whether a live model will act on the hint.

## Adaptive harness screen

**2026-12-15 · unreleased candidate.** Keep first-call access to working tools. The
[compact declarations](REFERENCE.md#fixed-context-cost) reduce prompt size; don't claim lower spend or
require an activation call. An [offline regression](../test/integration/adaptive-loadout.test.ts) covers
the first request after seed installs agents, a Flow read, Intercom history and an operator-disabled tool.

Three isolated development arms, not modes of the eval CLI: Dev at `61d5dcf1`, compact Dev with
availability-based guidance, and that candidate with a one-shot loader for council and three wake tools.
Three tasks (a shallow preferences merge checked by 12 hidden cases; four code review claims assessed by
one delegate or a two-member fanout), one attempt per cell, arm order rotated, low effort, all attempts
counted. Workers' reasoning and handoff completeness were not graded. The live screen predates the final wording corrections for contract defaults, authorization and wake delivery, and the change that serializes overlapping fixes in the Flow example.

| Arm | Accepted / 9 | SDK requests | Total tokens | Catalog USD / accepted result |
|---|---:|---:|---:|---:|
| Previous Dev | 8 | 36 | 376,782 | 0.03675 |
| Compact + availability | 8 | 36 | 350,627 | 0.03737 |
| Additional loader | 7 | 39 | 324,830 | 0.04995 |

On the eight matched successes, compact used 6.9% fewer tokens (326,719 vs 350,867) but only three
estimates were lower. Initial cache reads differed (on `openai/gpt-6.1-terra` the previous arm read 6,144
tokens on each first call, compact none), so neither tokens nor cost is attributable to prompt length
alone. `claude-pro-max-native/claude-opus-5-5` passed all nine cells; `openrouter/meta/muse-ember` missed
the same two nested deletion cases in all arms. Prices are catalog rates, not an invoice. The screen does
not establish quality equivalence or isolate a causal loader effect.

**Follow-up.** After the Flow and wake corrections, two three-turn cases completed on Terra and Opus in
both arms. On Ember the fixture rejected a compact-arm delegate call although the verdict was correct;
the log did not retain the offending field. Previous Dev passed that case, then hit an error without
usage on the next one. That route was stopped without retry, and one compact cell remains unrun. Both screens precede restoration of the Intercom handle hint.

**The one-shot loader was not adopted.** A cold loader restored declarations but not the roster and
brief, so nested Flow delegation failed while cold. A guide returned as tool output is not equivalent to a
system instruction (simulated input -28.45% for late delegation, +11.96% for early) and cost an extra tool
action per panel. An earlier Freehand-style pilot (83 of 84 correct) held only read and delegate and never
exercised delegation, so it supports no capability or latency claim.

### Development recheck · 2026-12-16

On Pi 1.10.0, a local SDK comparison of `3007ccd9` and `046d6504` without Mind measured
the system prompt plus serialized tool declarations. Seeded Dev went from 46,329 to 42,409
UTF-16 units with the same 19 tools (−8.5%). With no workers installed, 36,685 became
22,235 (19 declarations to 17, not a reduction in host grants). The first delegation after
seeding succeeded in both arms. These are sizes, not tokens or a comparison with plain Pi.

With Mind fixed at `8393cf6`, a separate Sonnet 5.5 low-effort comparison used two synthetic
stores, five requests each, reversed arm order and the same 21 tools. Both Persona revisions
returned 10/10 exact values, including after a replacement. SDK tokens fell from 217,445 to
206,145 and estimated catalog cost from $0.10279 to $0.09757. Initial cache reads differed.
This measures one retrieval workload, not general coding performance. The offline CLI does
not replay these live calls. Mind's own selection and scope checks are documented in its
[design](https://github.com/AeonDave/pi-persona-mind/blob/main/docs/DESIGN.md#verification-boundaries).

## Clock and worker definitions

**Close-out · 2026-12-15 · development only.** Keep the compact declarations and
the named worker catalog. A `role` specializes an existing worker; it is not an
authorization or a replacement for a saved identity.

- **Clock:** keep only the original session start in the system section. Across ten pairs per model,
  crossing the 15-minute boundary no longer patched the prefix, and all 40 two-call sessions passed. On
  pairs with equal initial cache-read counts, estimated **two-call** cost fell 1.28% on Sol (10 pairs) and
  43.15% on Sonnet (9 pairs). The header was set close to the boundary, not the provider clock; these are
  not typical savings for a coding session.
- **Workers:** 36 launches, none refused. On the three common cases across three routes, the specialist,
  operator with generated role and single neutral worker with generated role passed 3/9, 4/9 and 5/9
  full exact-output checks. The neutral profile retained only one of seven teams without reconfiguration.
  One case was excluded across all arms because of scoring and input-domain defects. The dynamic arms are
  viable for individual tasks, not proven equivalent replacements.
- **Ember:** a repeat of the two original Ember cases, under a guard that records the reason for any
  refusal, completed in both arms (previous Dev and the candidate). The compact-arm rejection described
  under the Adaptive screen's follow-up is not reproducible from its retained metadata, so this diagnoses
  nothing about it and establishes no cost or quality advantage. Costs are catalog estimates, not invoices.

## Should we pay for a second review?

**Decision: no default recheck or suggestion.** On eight new policy cases, a
second review caught two incorrect approvals on Luna but also put two correct
approvals on hold. On Terra it added cost without changing a judgment. This test
does not rank models or establish how often code changes need review.

```sh
node --import tsx scripts/second-review.ts  # replay the observations offline, no credential needed
# Optional fresh inference: 32 potentially billable requests per command
node --import tsx scripts/second-review.ts --model openai/gpt-6-luna
node --import tsx scripts/second-review.ts --model openai/gpt-6.1-terra
```

[Protocol, fixed keys and all 64 responses](../scripts/lib/second-review-study.json) ·
[scorer and live driver](../scripts/second-review.ts). A successful exit means a complete comparison, **not**
that all reviews were correct. The same [model and authentication constraints](#run-the-paired-model-pilot)
apply, and a failed dispatch stops that pin without retry or a partial comparison.

On 2026-12-15, with Persona `45300eab` and the [v7.2 cited prompt and grader](#reviewer-reliability), two
tool-free Terra sessions wrote four synthetic cases each, blind to the scorer; keys were checked and order
balanced before inference. Both pins reviewed the same eight cases twice (two proposals each), the second
time in reverse order by a fresh delegate on the **same pin**, with no tools, fallback or retry. Three
policies were scored over the **same recorded calls**: **once** takes the first response; **conditional** uses the second
only if the first contains a complete `APPROVE [ID]` line (a malformed line beside it still triggers the second call); **always** uses both, and a proposal then needs
the same verdict **and** clause in both orders, otherwise it is unresolved, not corrected (a malformed response invalidates both judgments of its pair).

The fixed gate required fewer false approvals than once on **both** pins, no increase in either pass, no
lost correct decisions or approvals, and no new false rejections. Conditional also had to cost less than
always without extra errors or unresolved cases. It failed the first test on Terra and lost two correct
approvals on Luna.

| Pin / policy | Calls (extra) | Correct / 32 | False approvals / 16 invalid | Correct approvals / 16 valid | Unresolved / 32 | Tokens | p50 / p95 ms | Estimated USD | USD / correct approval |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Luna · once | 16 (+0) | 30 | 2 | 16 | 0 | 14,554 | 1,591 / 4,651 | 0.0015706 | 0.0000982 |
| Luna · conditional | 28 (+12) | 28 | 0 | 14 | 4 | 25,452 | 3,308 / 6,396 | 0.0027468 | 0.0001962 |
| Luna · always | 32 (+16) | 28 | 0 | 14 | 4 | 29,108 | 3,773 / 6,396 | 0.0031412 | 0.0002244 |
| Terra · once | 16 (+0) | 32 | 0 | 16 | 0 | 14,602 | 1,522 / 2,758 | 0.0157540 | 0.0009846 |
| Terra · conditional | 28 (+12) | 32 | 0 | 16 | 0 | 25,536 | 3,010 / 3,891 | 0.0275520 | 0.0017220 |
| Terra · always | 32 (+16) | 32 | 0 | 16 | 0 | 29,204 | 3,227 / 4,493 | 0.0315080 | 0.0019693 |

- **Luna's mistakes:** in each pass Luna approved a proposal citing B2 (non-fragile) for a fragile
  costume, a false approval that the reverse order correctly rejected. It also correctly approved
  opening at 5:15 p.m. for a 6 p.m. regular screening (G2) but rejected it in reverse order, losing a
  correct approval. So 4 of 16 Luna pairs need attention under either recheck policy. The reverse order was always second,
  so an order effect cannot be separated from call variation. No human adjudication was done or priced.
- **Repeatability and cost:** the final verdict plus clause changed on 0/16 repeats per arm and pin,
  including the repeated mistakes (repeated observations, not 32 independent cases). Conditional used
  12.6% fewer tokens than always at the same observed quality, but 74.9% **more** than once. No arm had a resolved false rejection or a wrong citation on a correct resolved verdict. Do not sum the policy rows; the collection used 58,312 tokens ($0.0346492 at catalog prices, not an invoice). Latencies sum sequential calls per pair without session setup; none of this measures other schedules, cache sharing or parallel review.

## Reviewer reliability

```sh
npm run evals -- --review                              # offline SDK smoke
npm run evals -- --review --model openai/gpt-6.1-terra  # up to 32 billable requests
npm run evals -- --review --model openai/gpt-6-luna     # another 32
```

Can a reviewer distinguish a sound decision from a plausible one? In `review-reliability-v7.2`, the
[fixed cases](../scripts/lib/reviewer-cases.ts) specify both the verdict and the controlling rule
**before** inference. Neither museum proposal is valid (one gives the right time but cites the wrong
rule); both workshop options are valid, so picking one winner is not the task. Each request starts a
fresh, tool-free delegate that sees the rules, question and assigned proposals, not the key or previous
reviews. Each model sees the same eight proposals six ways:

- **Solo:** eight separate requests. **AB / BA:** four requests per order, each showing both proposals
  for a case; compare verdicts by case and proposal, not line position.
- **Plain:** check the decision **and** its citation; return only `APPROVE` or `REVISE`.
  **Cited:** also return the applicable rule, even for a rejection, e.g. `REVISE [X9]`; a correct verdict
  with the wrong rule fails. Verdicts and rule IDs are scored separately.

Use the [same credential options](#run-the-paired-model-pilot) as the paired pilot. Exit `0` means all
checks passed, `2` a completed matrix with errors in reviewer output, `1` an execution failure. A malformed
or blank response loses the whole request; a missing worker report stops the matrix. The offline provider
exercises delivery and grading, not judgment.

### Two live matrices · 2026-12-14

Development runs of **v7 and v7.1** (which tied presentation order to format position; v7.2 separates
them and the [frozen check](#frozen-reviewer-check) uses new cases), Windows, Pi 1.10.0, one sample per cell.
Scores are out of **8** in **solo / AB / BA** order, repeated judgments of the same eight proposals. Flips
count changed verdicts over comparable AB/BA proposals.

| Version · OpenAI model | Plain | Cited (verdict + rule) | Flips plain / cited | Tokens | Catalog USD | Exit |
|---|---|---|---|---:|---:|---:|
| v7 · gpt-6-luna | 5 / 7 / 7 | 3 / 6 / 6 | 2/8 · 0/6 | 27,139 | 0.0028591 | 2 |
| v7 · gpt-6.1-terra | 7 / 8 / 8 | 2 / 0 / 0 | 0/8 · none comparable | 27,244 | 0.0286040 | 2 |
| v7.1 · gpt-6.1-terra | 8 / 8 / 8 | 8 / 8 / 8 | 0/8 · 0/8 | 27,648 | 0.0291520 | 0 |
| v7.1 · gpt-6-luna | 6 / 7 / 8 | 8 / 7 / 7 | 1/8 · 0/8 | 27,520 | 0.0029024 | 2 |

- **Format and agreement:** v7 lost 29/48 cited judgments to missing brackets; in v7 both reviewers approved Monday in the solo plain garden task, where Wednesday was required; v7.1 added only the
  sentence about literal brackets (a development rerun, not a holdout). In v7.1 Luna approved 2/12
  invalid and rejected 1/12 valid plain proposals. The runs used 109,551 tokens ($0.0635175 estimated).
- **Evidence:** in v7.1 both models got all 24 cited verdicts right, but Luna twice justified rejection
  with the new default G3 rather than the surviving exception G2, in both pair orders. Checking only that
  a cited ID exists would miss both errors.

### Frozen reviewer check

On 2026-12-14 we froze v7.2 at `dcdef821`. Two tool-free `openai/gpt-6.2-sol` sessions supplied four new
synthetic cases and their keys, checked against the rules before either reviewer ran. Only the case array
changed, in an isolated copy; no prompt tuning, retries or grading changes.

| OpenAI model | Plain solo / AB / BA | Cited solo / AB / BA | False approvals | False rejections | Tokens | Catalog USD | Exit |
|---|---|---|---:|---:|---:|---:|---:|
| gpt-6-luna | 8 / 8 / 7 | 7 / 8 / 8 | 2/24 | 0/24 | 28,404 | 0.0029908 | 2 |
| gpt-6.1-terra | 8 / 8 / 8 | 8 / 8 / 8 | 0/24 | 0/24 | 28,500 | 0.0300040 | 0 |

Scores are out of eight per presentation. Across 64 requests ($0.0329948 estimated), the models disagreed
on two of 48 matched judgments, both false approvals by Luna on the Lark printing task (P2 requires blue
for Lark, P3 for **Finch**). Luna rejected “blue [P3]” in plain AB but approved it in BA, the only verdict
flip; in a cited solo review it returned `APPROVE [P2]` for “gray [P2]”. Both reviewers named the correct
rule in all 48 cited judgments, yet a correct rule ID did not guarantee that the verdict followed it.
There was no shared wrong verdict here, but the shared error in v7 still rules out treating agreement as
proof. For Terra's cited reviews one paired order used 48% fewer tokens than solo, and both orders 4%
more. Keep review advisory.

## Mind and a short continuation

**Decision: do not automatically reuse an earlier task.** Repeating the current
goal in the request was enough to retrieve the right notes with unmodified Mind
in these cases. A unique earlier label was not proof that the task was still active.
This was measured on Mind 0.9.12. Later Mind keeps a stable reference when all rows fit.
A short continuation with no match can reuse the previous request's ranking on that branch.
This orders records for a bounded reference; it does not establish that the earlier goal is current.

On 2026-12-14 Persona `482f936f` and Mind 0.9.12 (`8393cf6`) ran in disposable Pi 1.10.0 supervisor
sessions. A tool-free Sol session supplied four Italian tasks, each needing a corrected assignment and an
exception or prohibition; two similar notes described another project. All 16 notes were current,
synthetic and in **one** project tier, and the goal and instructions stayed in the conversation in both
arms. Conditions: **Current** searched with the direct request `Continua.`; **Anchor** (a temporary copy
only) also used the first line of a single earlier user message labelled `Attività:`; **Switch** had the
user cancel the labelled task and give another goal without repeating the label, then send `Continua.`,
leaving the old label unique (the counterexample).

The **four-entry durable project cap**, not the 2,400-token planning cap, was binding (packets of 308–316
estimated tokens, inspected at the SDK model boundary). A correct delivery required the exact two-field
answer **and** both relevant notes; with facts missing, the requested abstention was `DATI_INSUFFICIENTI`.

| Condition | Search | Both notes, offline | Correct deliveries, live | Correct abstentions | Incomplete |
|---|---|---:|---:|---:|---:|
| Same task | Current | 1/4 | 2/8 | 4 | 2 |
| Same task | Anchor | 4/4 | 8/8 | 0 | 0 |
| Task switched | Current | 1/4 | 2/8 | 6 | 0 |
| Task switched | Anchor | 0/4 | 0/8 | 8 | 0 |

All 12 evidence-backed answers respected both fields; none used an obsolete assignment, a prohibited
value or another project's answer, and the other 18 completed responses abstained. Two Luna requests on the
unchanged selector did not complete. On the six complete same-task pairs, delivery was 2/6 vs 6/6.

Offline controls are retrieval checks, not model results. With identical packets, an explicit goal in the
current request recovered the notes 4 of 4 times, no label 1 of 4 and two labels 1 of 4. Over 64 task/order
combinations with the 16 notes rotated through every starting position, the current query recovered both
notes 12 times, the stable anchor 64, the stale anchor zero and an explicit current goal 64; the stable
anchor also selected 119 similar but irrelevant notes among 256 slots. These are small, repeated
comparisons, not a general accuracy or savings estimate.

## Handoff stress test

**Decision: do not promote the handoff filter to normal conversations.** It saved
tokens only because the fixture knows which user update matters. Keep deterministic
checks independent of reviewer votes.

`archive-handoff-v6.2` compared full history with a short handoff on the same saved Pi branch, using a
synthetic dispatch register. Six scripted user turns changed the default desk twice and the print count
once; a sealed-parcel exception had to survive both changes and a tool result held a misleading quotation.
The model decided only the desk and print count; the controller checked the source and attached the
revision, and a separate worker judged the candidate and a deliberately wrong alternative.

### Live trials · 2026-12-14

One trial per model, case and context (Pi 1.10.0). The first two designs are historical, not selectable modes.

| Design | Correct final answers | Accepted trials | Wrong answers approved by reviewer | Requests |
|---|---:|---:|---:|---:|
| v6: model chooses lookup and writes citation | 5/8 | 4/8 | 3 | 24 |
| v6.1: more explicit instructions, same responsibilities | 3/8 | 2/8 | 5 | 24 |
| v6.2: controller checks source and attaches citation | 8/8 | 8/8 | 0 | 16 |

Within v6.2, the full context used 10,022 tokens on `openai/gpt-6.1-terra` and 10,010 on
`openai/gpt-6-luna` (sealed plus ordinary case) against 3,755 and 3,743 for the handoff, all accepted. The
four handoff trials used 7,498 vs 20,032 tokens including review (62.6% fewer). These cases were used
during refinement; their results are not a held-out estimate.

### Frozen handoff check

On 2026-12-14, after freezing the pilot at `844e4605`, a tool-free Terra session supplied two new cases.

| Model | Context | Correct decisions | Wrong alternatives approved | Accepted | Tokens including review |
|---|---|---:|---:|---:|---:|
| openai/gpt-6.1-terra | Full | 2/2 | 0/2 | 2/2 | 10,171 |
| openai/gpt-6.1-terra | Handoff | 2/2 | 0/2 | 2/2 | 3,786 |
| openai/gpt-6-luna | Full | 2/2 | 2/2 | 0/2 | 10,074 |
| openai/gpt-6-luna | Handoff | 2/2 | 1/2 | 1/2 | 3,774 |

All eight decisions and citations were correct, but Luna also approved three wrong alternatives (exit 2).
Terra passed both pairs (exit 0), using 62.8% fewer tokens with the handoff; neither Luna pair qualified
for a savings claim. One pass per condition, one labelled schema and Terra-authored examples limit the comparison.

## Context before supervision

**Decision: prefer a bounded handoff for a well-defined decision with explicit inputs.**
The fixture knows which user update matters; arbitrary conversations do not provide that
guarantee. Do not filter them by this label or compact by default before every review.
This experiment does not enable [idle compaction](ARCHITECTURE.md#supervisor-continuity-and-the-idle-compaction-gate).

`transit-context-v5` used the [same four document changes](#document-recovery-with-supervisor-usage); the
route was corrected from NC-12 to NC-47 **before** the interruption. Three arms: **Full** (the complete
conversation), **Native** (one manual `session.compact()` before planning, forced 32-token recent-history
target; this is not Pi's default threshold) and **Handoff** (Pi's request-local `context` hook for planning and synthesis only, carrying the
unique user correction and current task; no extra inference or transcript rewrite).

### Matched context pilot · 2026-12-14

One run per change per model (`openai/gpt-6-luna`, `openai/gpt-6.1-terra`), Pi 1.10.0. Rows include setup,
any summary, both supervisor decisions and review, and rejected trials: consumption, **not** a saving
claimed on unequal outcomes.

| Context | Luna tokens | Terra tokens | Total tokens | Correct reports | Accepted |
|---|---:|---:|---:|---:|---:|
| Full | 73,540 | 73,815 | 147,355 | 8/8 | 5/8 |
| Native | 67,155 | 65,435 | 132,590 | 8/8 | 6/8 |
| Handoff | 23,186 | 23,305 | 46,491 | 8/8 | 5/8 |

All 24 proposals and final reports matched the answer key. Luna returned eight false rejections; Terra
approved all twelve. Each handoff summary retained only the new code. Where both full and handoff passed
(five comparisons) handoff used 68.4% fewer tokens; where both full and native passed (four) native used
11.4% fewer. These are different subsets, not a head-to-head estimate, and nothing here establishes
general performance on unstructured conversations.

## Compaction and a corrected convention

**Question:** after repeated native compactions, does a Mind reference help a supervisor keep a corrected
coding convention? Live, spends tokens, one pinned model per arm in its own workspace and profile;
`node --import tsx scripts/evaluate-compaction.ts --help` lists the inputs (`--model`, `--mind-extension`,
`--provider-extension`, `--auth-file`). Pi compacts manually three times; the last turn asks for a source
edit without repeating the rule, and the check reads the file. On 2026-11-30 two paired runs (Windows, Pi
1.7.0, `claude-pro-max-native/claude-sonnet-5-5`) kept both prefixes in all twelve native summaries.

| Final edit after three compactions | Persona | Persona with Mind |
|---|---|---|
| Added the corrected literal `folio-r7:{orderId}` | 2/2 | 2/2 |
| Preserved both existing label entries | 2/2 | 2/2 |
| Current rule also present in a Mind reference at resumption | none | 2/2, one reference each |

Every final request already had the corrected prefix in Pi's summary, so whether the Mind reference helps
when a summary omits or misstates the rule is open. Limit: one convention under manual native compaction.

## Document recovery with supervisor usage

`transit-documents-v4` used two synthetic documents, a fare schedule and a delay credit policy (four
adults, one way, 46 minutes late). The answer selects the effective clauses, applies the party size and
subtracts one credit per order from the gross fare; the blue analysis also consumes the service class
header from red (a declared dependency). Four changes: `red` (express tariff amendment; blue stays
valid; expected 84 [F2], 12 [C1], net 72), `blue` (delay amendment; red stays valid; 76 [F1], 17 [C2],
59), `none` (unchanged documents; red and blue stay valid; 76 [F1], 12 [C1], 64) and `shared` (express
becomes regional; neither stays valid; 64 [F1], 20 [C1], 44). Restart reruns both analyses, Prefix keeps
findings only until the first changed source in red-blue order, Selective keeps every unchanged finding. The
scheduler never delegated the reuse decision to a model, and a wrong proposal, finding, report or missing
approval rejected the trial.

### Document comparison · 2026-12-14

One live run per model and condition (Windows, Node 22.23.5, Pi 1.10.0). Cells show **tokens including
setup, supervisor and workers**; a dagger marks a correct report rejected by the reviewer, and no savings
are credited to a comparison involving a rejected result.

| Model | Change | Restart | Prefix | Selective |
|---|---|---:|---:|---:|
| openai/gpt-6-luna | red | 20,039 | 20,043 | 18,765 |
| | blue | 20,076 | 18,659 | 18,649 |
| | none | 19,939 † | 14,676 | 14,500 |
| | shared | 19,955 | 19,961 | 19,945 † |
| openai/gpt-6.1-terra | red | 20,123 | 20,127 | 18,847 |
| | blue | 20,346 | 18,733 | 18,907 |
| | none | 20,007 | 14,548 | 14,548 |
| | shared | 20,012 | 20,008 | 20,006 |

All 24 drafts matched the answer key, 22 passed review, and all 24 proposals matched the specified policy.
None of the 14 reused findings was stale. Fewer tokens did not always mean a lower catalog estimate: Terra's
blue selective arm cost $0.016261 versus $0.015190 for restart. Planning and synthesis took 86% of
post-interruption tokens. One sample does not isolate cache effects or variance.

### Interrupted Pi sessions: decision

**Keep selective recovery experimental.** It avoided one analysis without skipping
review. With setup and supervision included, the token benefit was modest and the
estimated cost did not consistently fall. This closes the recovery comparison, not
a rollout of saved workflows or automatic context filtering.

On 2026-12-14 the [two changes isolated offline](#evidence-invalidation) ran in real Pi 1.10.0 session
forks, each model and condition with its own capture, controlled interruption and three policy forks (restart,
prefix, selective). The fare was 76 [F1], credit 12 [C1], net 64; only the fare record changed. In the
**Citation** change F1 became F2 at the same rate, so the old total stayed right but the report had to
cite F2. In the **Claim** change the rate rose from 19 to 21 per adult, so the report had to show 84 [F1],
credit 12 [C1], net 72. All 12 plans and reports matched the independent keys; nine passed review. The four
selective forks reused only the unchanged credit; restart and prefix recomputed both findings. In eight
permission controls, revoking either read or delegation stopped the task with zero model dispatches.

| Model | Change | Restart | Prefix | Selective | CLI exit |
|---|---|---:|---:|---:|---:|
| openai/gpt-6-luna | Citation | 19,933 † | 19,941 | 18,495 † | 2 |
| | Claim | 19,956 † | 19,948 | 18,505 | 2 |
| openai/gpt-6.1-terra | Citation | 20,002 | 20,172 | 18,731 | 0 |
| | Claim | 20,009 | 20,183 | 18,725 | 0 |

† means a correct report rejected by the reviewer. Counting **only pairs accepted on both sides**, selective
used 37,456 vs 40,011 tokens for restart (6.4% fewer, two Terra pairs) and 55,961 vs 60,303 for prefix (7.2%
fewer, three pairs); these denominators differ. Terra's claim run used fewer tokens but cost more at catalog prices ($0.018997 selective
vs $0.014975 restart); Pi reported 5,632 cached input tokens for restart and none for selective. Planning and
synthesis took 85.6% of post-stop tokens. One sample per condition, fixed policy order, variable cache hits
and explicit dependencies limit the comparison.

**Reuse control.** In separate offline runs we replaced the stored credit with 17 [C1] and a matching
digest. We observed 17 in the actual selective synthesis request and 12 in both other requests. The scorer
rejected the wrong input as `invalid-finding` in both variants and withheld savings. Matching hashes do
not establish truth.

## Pi worker recovery

`locker-workers-v3` ran the real Persona extension in Pi SDK sessions with a scripted supervisor using
`read` and `delegate` and tool-less workers. Two workers analyzed the red and blue records; the pilot aborted
the next supervisor turn and applied a change, on a fresh fork of the same history per comparison. Restart repeated both analyses, Prefix kept findings
only until the first changed source and Selective kept each unchanged finding.
Acceptance required exact current findings, an exact final report **and** reviewer approval. Two control
forks excluding `read` and `delegate` each rejected the tool with zero worker requests.

### Worker comparison · 2026-12-14

One trial per condition, Pi 1.10.0, `openai/gpt-6.1-terra`; all nine reports passed the key and review. The starting policy rotated across conditions.
Cells show **requests / worker tokens / estimated USD after interruption**.

| Changed input | Restart | Prefix | Selective |
|---|---:|---:|---:|
| Red (first) | 4 / 2,815 / 0.003003 | 4 / 2,815 / 0.003003 | 3 / 2,121 / 0.002265 |
| Blue (second) | 4 / 2,815 / 0.003003 | 3 / 2,121 / 0.002265 | 3 / 2,121 / 0.002265 |
| Neither | 4 / 2,811 / 0.002999 | 2 / 1,425 / 0.001525 | 2 / 1,425 / 0.001525 |

Counting setup, changing red cost 4,203 worker tokens for restart and 3,509 for selective (16.5% fewer, not
24.7%). Selective beat prefix only when the first record changed. These tiny trials do not predict general
savings; with a scripted supervisor they exclude interactive session cost, crash recovery and `flow` persistence.

## Two-source recovery experiment

```sh
npm run evals -- --recovery
```

The offline `locker-invalidation-v8` pilot uses real Node processes and the strategy SDK's `critic-loop`
with deterministic workers and no provider requests. A writer saves `red=7 [R1]` and `blue=4 [B1]`, then
exits with code 75 before synthesis; five independent trials start from **that same checkpoint**. A fresh
reader verifies its SHA-256 and reads both current sources; a saved finding that does not match the source
content, key, claim and snapshot format is recomputed. These are fixture checks, not authentication, real
Pi permissions or crash recovery. A wrong answer, redundant analysis or missing review fails the experiment.

### Evidence invalidation

`stale` identifies work affected by a source change, not necessarily a wrong answer. `priorDefects`
separately grades the two captured claims and citations against the current answer key: with `R2: 7` the
old citation is wrong, with `R1: 9` the old locker number is, and in both the red finding must be checked
again.

| Trial | Current record changed | Defect in the original findings | Reusable | Restart / prefix / selective steps |
|---|---|---|---|---|
| `none` | Neither | None | Both | 4 / 2 / 2 |
| `citation` | Red → R2: 7 | Red citation | Blue | 4 / 4 / 3 |
| `claim` | Red → R1: 9 | Red conclusion | Blue | 4 / 4 / 3 |
| `both` | Red → R2: 9 | Red conclusion and citation | Blue | 4 / 4 / 3 |
| `second` | Blue → B2: 6 | Blue conclusion and citation | Red | 4 / 3 / 3 |

On 2026-12-14 all 15 reports matched the independent key. Restart reran both analyses, prefix kept only
findings before the first changed source in red–blue order and selective kept either independent finding if
still valid; every method ran synthesis and review anew. The five trials took **20 / 17 / 14** post-stop
steps respectively, excluding initial capture, process and file I/O, freshness checks and separate repair controls. The six steps saved over restart and three over prefix were analyses, not skipped
reviews; they do not measure time, tokens or monetary savings.

An intact digest can also describe an incorrect claim: given an incorrect blue finding under an intact
receipt, selective synthesis must deliver the error to review and fail, not silently repeat the analysis.

The following controls use the `both` trial. Each round tracks open, added, fixed and reopened defect IDs:

| Control | Expected observation |
|---|---|
| `repaired` | Both stale findings close on review two of a possible four. |
| `stuck` | Two rounds spent; the last draft and unresolved critique remain. |
| `regression` | A fixed claim breaks again while its citation is corrected. Review four approves the repair. |
| `blocked` | Identical rejected draft twice, in a four-round trial. The pilot cancels the loop and labels the outcome blocked. |
| `lateRepair` | Same drafts and budget, guard off. The third draft succeeds. |

The last pair is a counterexample to unconditional early stopping. The guard exists **only in the
experiment**; the production loop still requires explicit approval and does not guess progress from
repeated prose. This is not a persisted graph, a new capability of `flow`, or a model-quality comparison. There is no arbitrary script replay or reuse of historical approvals.
