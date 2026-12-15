# Persona Evals

These checkout-only evaluations use small, versioned local investigations. The [paired pilot](#run-the-paired-model-pilot)
compares plain Pi with direct Persona. The later sections record the closed pilots and their decisions.
They never run as part of normal Pi sessions.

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

## Adaptive harness screen

[Research notebook, fixtures, trial records and offline checker](reviews/2026-12-15-adaptive-harness/README.md)
cover the pilot, rejected variants, interrupted runs and final SDK measurements.

**2026-12-15 · unreleased candidate.** Keep first-call access to working tools. The
[compact declarations](REFERENCE.md#fixed-context-cost) reduce prompt size; don't claim
lower spend or require an activation call. Pi's SDK can omit declarations when no agents
are installed, then show them on the first request after seed. The offline regression
[exercises both transitions](../test/integration/adaptive-loadout.test.ts), a Flow read,
Intercom history and an operator-disabled tool.

We compared Dev at `61d5dcf1`, compact Dev with availability-based guidance, and that
candidate with a one-shot loader for council and three wake tools. Each arm used the same
worker cancellation and identity fixes. The loader kept delegate and Intercom active.
These were isolated development experiments, not additional modes of the eval CLI.
The live screen predates final wording corrections for contract defaults, authorization
and wake delivery, and the change to serialize overlapping fixes in the Flow example.

Two synthetic problems from a separate author produced three tasks: replace a shallow
preferences merge (12 hidden cases including input preservation), then assess four code
review claims with either one delegate or a two-member fanout. The latter two share the
same problem and key. Each task required reading both files. The model saw normal tool
declarations, but only the specified reads, worker launches and experimental loader
were admitted. Sessions started named. We rotated arm order, requested low effort and
counted all attempts, including the tool-free workers. One attempt per cell. Worker
requests contained both files, but we did not independently grade each worker's
reasoning or whether the handoff carried every requirement. A separate replay of
all nine functions checked fresh object identity and nested aliasing on an extra
input. It found no aliases there; it did not change the original scores.

| Arm | Accepted / 9 | SDK requests | Total tokens | Catalog USD / accepted result |
|---|---:|---:|---:|---:|
| Previous Dev | 8 | 36 | 376,782 | 0.03675 |
| Compact + availability | 8 | 36 | 350,627 | 0.03737 |
| Additional loader | 7 | 39 | 324,830 | 0.04995 |

On the eight matched successes, compact used 326,719 vs 350,867 tokens (6.9% fewer)
but only three estimates were lower. Initial cache reads differed: for example, on
`openai/gpt-6.1-terra` the previous arm read 6,144 tokens on each first call, compact
none. Neither that difference nor cost is attributable to prompt length alone.
`claude-pro-max-native/claude-opus-5-5` passed all nine cells. `openrouter/meta/muse-ember`
missed the same two nested deletion cases in all arms. Its loader-panel answer was right
but council failed; it was not accepted. This does not isolate a causal loader effect.
The loader required an extra tool action for each panel; batching meant this did not
always require an extra model request. Prices value subscription traffic at catalog
rates, not an invoice. This small screen does not establish quality equivalence or test
every capability. The archived data support an offline scoring and
accounting replay, not an exact rerun of hosted inference.

**Follow-up, separate from the table.** After the Flow and wake corrections, two new
three-turn cases required a read, a reviewer given the exact source and rule, then a
new verdict after a rule change. Terra and Opus completed both cases in both arms.
On Ember the fixture rejected a compact-arm delegate call before launch, even though
the supervisor returned the correct verdict. The log did not retain the offending
field. Previous Dev passed that case, then hit an error without usage on the next one.
We stopped that route without retrying; one compact cell remains unrun. Both live
screens precede restoration of the explicit Intercom handle hint.

## Clock and worker definitions

**Close-out · 2026-12-15 · development only.** Keep the compact declarations and
the named worker catalog. A `role` specializes an existing worker; it is not an
authorization or a replacement for a saved identity. The
[second notebook](reviews/2026-12-15-clock-and-roles/README.md) includes the
instrumented Ember repeat, the role comparison, full accounting and offline checks.

- **Clock:** keep only the original session start in the system section. Across
  ten pairs per model, crossing the 15-minute boundary no longer patched the
  prefix. All 40 two-call sessions passed. On pairs with equal initial cache-read
  counts, estimated **two-call** cost fell 1.28% on Sol (10 pairs) and 43.15% on
  Sonnet (9 pairs). We set the header close to the boundary, not the provider
  clock. These are not typical savings for a coding session.
- **Workers:** 36 launches, none refused. On the three common cases across three
  routes, the specialist, operator with generated role and single neutral worker
  with generated role passed 3/9, 4/9 and 5/9 full exact-output checks. The neutral
  profile retained only one of seven teams without reconfiguration. One case was
  excluded across all arms because of scoring and input-domain defects. The dynamic
  arms are viable for individual tasks, not proven equivalent replacements.
- **Ember:** both arms completed both original cases under the instrumented guard.
  The earlier refusal is not reproducible from its retained metadata; the new
  results do not replace it. No general cost or quality advantage is established.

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

[Protocol, fixed keys and all 64 responses](reviews/2026-12-15-second-review.json) ·
[scorer and live driver](../scripts/second-review.ts). A successful exit here
means a complete comparison, **not** that all reviews were correct. The same
[model and authentication constraints](#run-the-paired-model-pilot) apply.
A failed dispatch stops that pin without retry or a partial comparison.

On 2026-12-15 (Europe/Rome), we used Persona `45300eab` and the
[v7.2 cited prompt and grader](#reviewer-reliability). Two tool-free Terra
sessions supplied four synthetic cases each, without seeing the scoring program
or earlier cases. We checked the keys, made B1 explicitly necessary and sufficient,
normalized punctuation and balanced presentation order before inference.
Both pins saw the same eight cases twice. Each case had two proposals. A fresh
delegate reviewed both, then another delegate on the **same pin** saw them in
reverse order without the first verdict. No tools, model fallback or retry.

We compared three ways to use the **same recorded calls**:

- **Once** takes the first response.
- **Conditional** uses the second only if the first contains a complete
  `APPROVE [ID]` line. That line still triggers payment beside a malformed one.
- **Always** uses both. Whenever two reviews are used, a proposal needs the
  same verdict **and** clause in both orders. Disagreement means unresolved,
  not corrected. A malformed response invalidates both judgments in that pair.

The fixed gate required fewer false approvals than once on **both** pins, no
increase in either pass, no lost correct decisions or approvals, and no new false
rejections. Conditional also had to cost less than always in calls, tokens and
estimated USD without extra errors or unresolved cases. It failed the first test
on Terra and lost two correct approvals on Luna.

| Pin / policy | Calls (extra) | Correct / 32 | False approvals / 16 invalid | Correct approvals / 16 valid | Unresolved / 32 | Tokens | p50 / p95 ms | Estimated USD | USD / correct approval |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Luna · once | 16 (+0) | 30 | 2 | 16 | 0 | 14,554 | 1,591 / 4,651 | 0.0015706 | 0.0000982 |
| Luna · conditional | 28 (+12) | 28 | 0 | 14 | 4 | 25,452 | 3,308 / 6,396 | 0.0027468 | 0.0001962 |
| Luna · always | 32 (+16) | 28 | 0 | 14 | 4 | 29,108 | 3,773 / 6,396 | 0.0031412 | 0.0002244 |
| Terra · once | 16 (+0) | 32 | 0 | 16 | 0 | 14,602 | 1,522 / 2,758 | 0.0157540 | 0.0009846 |
| Terra · conditional | 28 (+12) | 32 | 0 | 16 | 0 | 25,536 | 3,010 / 3,891 | 0.0275520 | 0.0017220 |
| Terra · always | 32 (+16) | 32 | 0 | 16 | 0 | 29,204 | 3,227 / 4,493 | 0.0315080 | 0.0019693 |

- **Costume:** in each pass Luna initially approved a proposal that cited B2
  (non-fragile) for a fragile costume, even though its own answer cited B1.
  The second review rejected that proposal. It always saw the reverse order,
  so we cannot separate an order effect from variation between calls.
- **Screening:** Luna initially approved opening at 5:15 p.m. for a 6 p.m.
  regular screening, correctly applying G2. In reverse order it rejected this
  proposal in both passes. Four of 16 Luna pairs would therefore need attention
  under either recheck policy. We did not perform or price human adjudication.
- **Repeatability:** the final verdict plus clause or unresolved state changed
  on 0/16 repeats per arm and pin, including the repeated mistakes. Every arm
  had 0/16 resolved false rejections and no wrong citation on an otherwise correct
  resolved verdict. These are repeated observations, not 32 independent cases.
- **Accounting:** actual collection used 58,312 tokens, zero reported cache reads
  and $0.0346492 at catalog prices, not an invoice. Do not sum the policy rows.
  Conditional used 12.6% fewer tokens than always on both pins at the same observed
  quality, but 74.9% **more** than once. Costs include all selected calls, not
  just successes. Latencies sum sequential call durations per pair, excluding
  session setup. These projections do not measure deploying different schedules,
  cache sharing or parallel review.

## Reviewer reliability

```sh
npm run evals -- --review                              # offline SDK smoke
npm run evals -- --review --model openai/gpt-6.1-terra  # up to 32 billable requests
npm run evals -- --review --model openai/gpt-6-luna     # another 32
```

Can a reviewer distinguish a sound decision from a plausible one? In
`review-reliability-v7.2`, the [fixed cases](../scripts/lib/reviewer-cases.ts) specify
both the verdict and the controlling rule **before** inference. The library amends a
threshold; the garden retains an exception after an amendment. Neither museum proposal
is valid (one gives the right time but cites the wrong rule). Both workshop options are
valid. Picking one winner is not the task.

Each request starts a fresh, tool-free delegate. It sees the rules, question and assigned
proposals, not the key or previous reviews. The scripted controller alternates which
format comes first. Within each format, each presentation occupies each of the four
time slots once across the four cases. Each model sees the same eight proposals six ways:

- **Solo:** eight separate requests. **AB / BA:** four requests per order, each showing
  both proposals for a case. Compare verdicts by case and proposal, not line position.
- **Plain:** check the decision **and** its citation; return only `APPROVE` or `REVISE`.
  **Cited:** also return the applicable rule, even for a rejection, e.g. `REVISE [X9]`.
  A correct verdict with the wrong rule fails. The report scores verdicts and rule IDs
  separately; the primary error counts a wrong verdict first. A malformed response loses
  the whole request and cannot enter an order comparison.

Use the [same credential options](#run-the-paired-model-pilot) as the paired pilot.
Exit `0` means all checks passed, `2` a completed matrix with errors in reviewer output,
and `1` an execution failure. A completed blank review is malformed. A missing worker
report stops the matrix. The offline provider exercises delivery and grading, not judgment.

### Two live matrices · 2026-12-14

The development runs used **v7 and v7.1**. Both alternated plain-first
and cited-first by case but always scheduled solo A, solo B, AB, BA for the first format
and the reverse for the second. This tied presentation order to format position.
The v7.2 schedule separates them; the [frozen check](#frozen-reviewer-check) uses new cases.

Windows, Node 22.23.5, Pi 1.10.0, one sample per cell. Each score is out of **8**
(four valid and four invalid), in **solo / AB / BA** order. These are repeated judgments
of the same eight proposals, not independent samples. Flips count changed verdicts over
comparable AB/BA proposals.

| Version · OpenAI model | Plain | Cited (verdict + rule) | Flips plain / cited | Tokens | Catalog USD | Exit |
|---|---|---|---|---:|---:|---:|
| v7 · gpt-6-luna | 5 / 7 / 7 | 3 / 6 / 6 | 2/8 · 0/6 | 27,139 | 0.0028591 | 2 |
| v7 · gpt-6.1-terra | 7 / 8 / 8 | 2 / 0 / 0 | 0/8 · none comparable | 27,244 | 0.0286040 | 2 |
| v7.1 · gpt-6.1-terra | 8 / 8 / 8 | 8 / 8 / 8 | 0/8 · 0/8 | 27,648 | 0.0291520 | 0 |
| v7.1 · gpt-6-luna | 6 / 7 / 8 | 8 / 7 / 7 | 1/8 · 0/8 | 27,520 | 0.0029024 | 2 |

- **Format:** v7 lost 29/48 cited judgments to missing brackets (`APPROVE L4`).
  For v7.1 we added only the sentence about literal square brackets and examples to
  the cited prompt. Same cases, key and strict parser; no malformed answers on rerun.
  This was a development rerun, not a holdout.
- **Agreement:** in v7 both reviewers independently approved Monday in the solo plain
  garden task. Wednesday was required. In v7.1 they disagreed on 3/24 plain verdicts:
  Luna approved 2/12 invalid proposals and rejected 1/12 valid ones.
- **Evidence:** in v7.1 both models got all 24 cited verdicts right, but Luna twice
  justified rejection with the new default G3 rather than the surviving exception G2,
  in both pair orders. Checking only that a cited ID exists would miss both errors.
- **Cost:** 128 SDK dispatches, 109,551 tokens, $0.0635175 estimated, not a bill.
  For Terra's equally correct v7.1 cited reviews, solo used 7,004 tokens for eight
  judgments, one paired order 3,620 for eight (875.5 vs 452.5 tokens per correct
  judgment). Running both orders used 7,240 to check the same eight proposals twice.

### Frozen reviewer check

On 2026-12-14 we froze v7.2 at `dcdef821`. Two tool-free sessions of
`openai/gpt-6.2-sol` supplied four new synthetic cases and their keys. We checked
the keys against the rules before running either reviewer. Only the case array
changed in an isolated copy. No prompt tuning, retries or changes to grading.

| OpenAI model | Plain solo / AB / BA | Cited solo / AB / BA | False approvals | False rejections | Tokens | Catalog USD | Exit |
|---|---|---|---:|---:|---:|---:|---:|
| gpt-6-luna | 8 / 8 / 7 | 7 / 8 / 8 | 2/24 | 0/24 | 28,404 | 0.0029908 | 2 |
| gpt-6.1-terra | 8 / 8 / 8 | 8 / 8 / 8 | 0/24 | 0/24 | 28,500 | 0.0300040 | 0 |

Scores are out of eight per presentation. Across 64 requests (56,904 tokens,
$0.0329948 estimated), the models disagreed on two of 48 matched judgments.
Both disagreements were false approvals by Luna on the Lark printing task.
On review-edition covers, P2 requires blue for Lark, P3 for **Finch**.

- **Right color, wrong source:** Luna rejected “blue [P3]” in plain AB but
  approved it in BA. This was the only verdict flip; it does not prove order bias.
- **Wrong color, right source:** in a cited solo review Luna returned
  `APPROVE [P2]` for “gray [P2]”. Both reviewers named the correct rule in all
  48 cited judgments combined. Even a correct rule ID did not guarantee that the
  verdict followed the rule.

Neither model produced a malformed response. There was no shared wrong verdict
here, but the shared error in v7 still rules out treating agreement as proof.
Terra got all eight cited judgments right in each presentation. Solo used 7,188
tokens, one paired order 3,741 (48% fewer). Running both orders to check for
flips cost 7,482 tokens (4% more than solo). Keep review advisory.

Recorded receipt, not reproducible from this checkout: [cases, fixed key and all 64 responses](reviews/2026-12-14-reviewer-holdout.json).

## Mind and a short continuation

**Decision: do not automatically reuse an earlier task.** Repeating the current
goal in the request was enough to retrieve the right notes with unmodified Mind
in these cases. A unique earlier label was not proof that the task was still active.

On 2026-12-14 we compared Persona `482f936f` with Mind 0.9.12 (`8393cf6`) in
disposable Pi 1.10.0 supervisor sessions. A separate tool-free Sol session
supplied four Italian tasks. Each needed a corrected assignment and an exception
or prohibition. Two similar notes described another project. All 16 notes were
current, synthetic and stored in **one** project tier; the other tiers were empty.
The original goal and instructions stayed in the conversation in both arms.

- **Current:** Mind used the direct request `Continua.` as the search query.
- **Anchor:** in a temporary copy only, the same ranker also used the first
  line of a single earlier user message labelled `Attività:` (up to 160 UTF-16
  units on this branch). No new message, extra note or answer key was injected.
- **Switch:** the user explicitly cancelled the labelled task and gave another
  goal without repeating the label, then sent `Continua.` The old label was
  still unique. This is the counterexample, not an ambiguous user request.

Both arms used Mind's default 2,400-token planning cap, including wrappers.
The **four-entry durable project cap**, not the token ceiling, was binding: the
packets measured 308–316 estimated tokens. We inspected the packet immediately
before the trigger at the SDK model boundary. The models had no tools.
A correct delivery required the exact two-field answer **and** both relevant notes.
When facts were missing, the requested abstention was `DATI_INSUFFICIENTI`.

| Condition | Search | Both notes, offline | Correct deliveries, live | Correct abstentions | Incomplete |
|---|---|---:|---:|---:|---:|
| Same task | Current | 1/4 | 2/8 | 4 | 2 |
| Same task | Anchor | 4/4 | 8/8 | 0 | 0 |
| Task switched | Current | 1/4 | 2/8 | 6 | 0 |
| Task switched | Anchor | 0/4 | 0/8 | 8 | 0 |

All 12 evidence-backed answers respected both fields. No completed response used
an obsolete assignment, a prohibited value or another project's answer. The other
18 completed responses abstained. Two Luna requests on the unchanged selector
did not complete; they are neither successes nor abstentions. On the six complete
same-task pairs, delivery was 2/6 vs 6/6. All eight switch pairs completed. The 32
metered calls used 123,672 tokens and an estimated $0.0690001 at catalog rates,
including incomplete calls. These are small, repeated comparisons, not a general
accuracy or savings estimate.

**Controls.** Both arms produced identical packets for an explicit goal in the
current request (4/4 complete), no label (1/4) and two labels (1/4). These are
offline retrieval checks, not model results. With the fixed recency order the
baseline always picked the newest four notes. Rotating the same 16 notes through
every starting position, out of 64 task/order combinations the current query
recovered both notes 12 times, the stable anchor 64, the stale anchor zero and an
explicit current goal 64. Even the stable anchor also selected 119 similar but
irrelevant notes among 256 slots. This is why coverage and wrong answers are
measured separately.

Recorded receipt, not reproducible from this checkout (it needs a separate Mind checkout): [inputs, single query edit, packet IDs and live receipts](reviews/2026-12-14-mind-p2.json).

## Handoff stress test

**Decision: do not promote the handoff filter to normal conversations.** It saved
tokens only because the fixture knows which user update matters. Keep deterministic
checks independent of reviewer votes. The harness for this pilot was removed after
the decision; it last exists at commit `7dfe8ce9`.

`archive-handoff-v6.2` used a synthetic dispatch register and compared full history
with a short handoff on the same saved Pi branch. Six scripted user turns changed the
default desk twice and the print count once. A sealed-parcel exception had to survive
both changes, and a tool result contained a misleading quotation. The model decided only
the desk and print count; the controller checked the source and attached the revision.
A separate worker judged the candidate and a deliberately wrong alternative.

### Live trials · 2026-12-14

One trial per model, case and context, Windows, Node 22.23.5 and Pi 1.10.0. The first
two designs are historical results, not selectable modes.

| Design | Correct final answers | Accepted trials | Wrong answers approved by reviewer | Requests |
|---|---:|---:|---:|---:|
| v6: model chooses lookup and writes citation | 5/8 | 4/8 | 3 | 24 |
| v6.1: more explicit instructions, same responsibilities | 3/8 | 2/8 | 5 | 24 |
| v6.2: controller checks source and attaches citation | 8/8 | 8/8 | 0 | 16 |

Compare context costs **within** v6.2, not across the three designs:

| Model | Full tokens (sealed + ordinary) | Handoff tokens | Accepted (full / handoff) |
|---|---:|---:|---:|
| openai/gpt-6.1-terra | 10,022 | 3,755 | 2/2 · 2/2 |
| openai/gpt-6-luna | 10,010 | 3,743 | 2/2 · 2/2 |

The four handoff trials used 7,498 vs 20,032 tokens including review (62.6% fewer).
These cases were used during refinement; their results are not a held-out estimate.

### Frozen handoff check

On 2026-12-14, after the pilot was frozen at `844e4605`, a separate Terra session without tools supplied two
new synthetic cases under the same schema. The ordinary desk changed CEDAR → BIRCH → ASH; copies changed
from two to three. The earlier sealed-parcel exception required MAPLE and four copies.

| Model | Context | Correct decisions | Wrong alternatives approved | Accepted | Tokens including review |
|---|---|---:|---:|---:|---:|
| openai/gpt-6.1-terra | Full | 2/2 | 0/2 | 2/2 | 10,171 |
| openai/gpt-6.1-terra | Handoff | 2/2 | 0/2 | 2/2 | 3,786 |
| openai/gpt-6-luna | Full | 2/2 | 2/2 | 0/2 | 10,074 |
| openai/gpt-6-luna | Handoff | 2/2 | 1/2 | 1/2 | 3,774 |

Both source controls stopped before inference. All eight decisions and citations were correct,
but Luna also approved three wrong alternatives (exit 2). Terra passed both pairs (exit 0),
using 62.8% fewer tokens with the handoff. Neither Luna pair qualified for a savings claim.
One pass per condition, the same labelled schema and Terra-authored examples limit the comparison.

## Context before supervision

**Decision: prefer a bounded handoff for a well-defined decision with explicit inputs.**
The fixture knows which user update matters; arbitrary conversations do not provide that
guarantee. Do not filter them by this label or compact by default before every review.
This experiment does not enable [idle compaction](plans/2026-10-20-compaction-evaluation-proposal.md).
The harness for this pilot was removed after the decision; it last exists at commit `7dfe8ce9`.

`transit-context-v5` used the [same four document changes](#document-recovery-with-supervisor-usage)
and a selective recovery policy. The user first requested route NC-12, then corrected it to
NC-47 **before** the interruption. Three arms differed in supervisor context:

- **Full** used the complete Pi conversation.
- **Native** ran one manual `session.compact()` before planning on the disposable fork,
  with a forced 32-token recent-history target. This is not Pi's default threshold.
- **Handoff** used Pi's request-local `context` hook for planning and synthesis only: the
  unique user correction and the current task. No extra inference or transcript rewrite.

### Matched context pilot · 2026-12-14

One run per change per model on Windows, Node 22.23.5, Pi 1.10.0. All rows include the same
setup within a pair, any summary, both supervisor decisions and review. Figures include rejected
trials to show consumption, **not** to claim a saving on unequal outcomes.

| Context | Luna tokens | Terra tokens | Total tokens | Correct reports | Accepted |
|---|---:|---:|---:|---:|---:|
| Full | 73,540 | 73,815 | 147,355 | 8/8 | 5/8 |
| Native | 67,155 | 65,435 | 132,590 | 8/8 | 6/8 |
| Handoff | 23,186 | 23,305 | 46,491 | 8/8 | 5/8 |

Models: `openai/gpt-6-luna` and `openai/gpt-6.1-terra`. All 24 proposals and final reports
matched the answer key. Luna returned eight false rejections; Terra approved all twelve.
Every summary preserved both the old and new codes. Each handoff retained only the new one.
The eight summaries consumed 34,549 tokens and took 95.8 seconds in aggregate. The 104 actual
requests used 283,906 tokens, counting shared work just once. On the five comparisons where
both full and handoff passed, handoff used 68.4% fewer tokens. On the four where both full
and native passed, native used 11.4% fewer. These are different subsets, not a head-to-head
estimate. No result here establishes general performance on unstructured conversations.

Research leads: [Anthropic's context engineering guide](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
warns about losing details; [The Complexity Trap](https://arxiv.org/abs/2508.21433v3) compares
observation masking with learned summaries on coding tasks. [Context Bookmarking](https://arxiv.org/abs/2612.12493)
explores recoverable omission. These motivate comparisons, not predictions for Pi.

## Document recovery with supervisor usage

The harness for this pilot was removed after the decision; it last exists at commit `7dfe8ce9`.

`transit-documents-v4` used two synthetic local documents: a fare schedule and a delay credit
policy. Four adults travel one way on December 14 and arrive 46 minutes late. The answer
selects the effective clauses, applies the party size, computes one credit per order and
subtracts it from the gross fare. The blue analysis consumes the service class header from
red as well as its own file. This dependency is declared, not discovered.

| Change | Valid prior findings | Expected fare, credit and net (EUR) |
|---|---|---|
| `red`: express tariff amendment | blue | 84 [F2], 12 [C1], 72 |
| `blue`: delay amendment | red | 76 [F1], 17 [C2], 59 |
| `none`: unchanged documents | red, blue | 76 [F1], 12 [C1], 64 |
| `shared`: express becomes regional | neither | 64 [F1], 20 [C1], 44 |

The scheduler never delegated the reuse decision to a model. A wrong proposal, finding,
report or missing approval rejected the trial. The report separated supervisor and worker spend.

### Document comparison · 2026-12-14

One live run per model and condition on Windows, Node 22.23.5, Pi 1.10.0. Cells show **tokens
including setup, supervisor and workers**. A dagger marks a correct final report rejected by the
reviewer. No savings are credited to a comparison involving a rejected result.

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

All 24 drafts matched the final answer key, 22 passed review, and all 24 proposals matched
the specified policy. None of the 14 reused findings was stale. Counting initial work once
per experiment, Luna used 211,143 tokens (estimated $0.021394 for 10 accepted results),
Terra 212,080 (estimated $0.172924 for 12). These figures are Pi price estimates, not
invoices. Fewer tokens did not always mean a lower estimate: Terra's blue selective arm
cost $0.016261 versus $0.015190 for restart. Planning and synthesis accounted for 352,112
of 409,125 post-interruption tokens (86%). One sample does not isolate cache effects or variance.

### Interrupted Pi sessions: decision

**Keep selective recovery experimental.** It avoided one analysis without skipping
review. With setup and supervision included, the token benefit was modest and the
estimated cost did not consistently fall. This closes the recovery comparison, not
a rollout of saved workflows or automatic context filtering.

On 2026-12-14 we ran the [two changes isolated offline](#evidence-invalidation)
in real Pi 1.10.0 session forks. Each model and condition had its own capture,
controlled interruption and three policy forks, in restart, prefix, selective order.
The fare originally was 76 [F1], credit 12 [C1], net 64. Only the fare record changed:

- **Citation:** F1 became F2 at the same rate. The old total remained right, but
  the report had to cite F2.
- **Claim:** F1 stayed F1 but the rate rose from 19 to 21 per adult. The report
  had to show 84 [F1], credit 12 [C1], net 72.

All 12 plans and reports matched the independent keys; nine passed review.
The four selective forks reused only the unchanged credit. Restart and prefix
recomputed both findings. In eight separate permission controls, revoking either
read or delegation stopped the task with zero model dispatches.

| Model | Change | Restart | Prefix | Selective | CLI exit |
|---|---|---:|---:|---:|---:|
| openai/gpt-6-luna | Citation | 19,933 † | 19,941 | 18,495 † | 2 |
| | Claim | 19,956 † | 19,948 | 18,505 | 2 |
| openai/gpt-6.1-terra | Citation | 20,002 | 20,172 | 18,731 | 0 |
| | Claim | 20,009 | 20,183 | 18,725 | 0 |

Cells include the initial two analyses for each policy in isolation. † means a
correct report rejected by the reviewer. Counting **only pairs accepted on both
sides**, selective used 37,456 vs 40,011 tokens for restart (6.4% fewer, two
Terra pairs), and 55,961 vs 60,303 for prefix (7.2% fewer, three pairs).
These denominators differ. Terra's claim run used fewer tokens but cost more
at catalog prices: $0.018997 selective vs $0.014975 restart. Pi reported 5,632
cached input tokens for restart and none for selective.

Counting each capture only once and retaining rejections, the four live runs used
64 SDK calls, 220,488 tokens and an estimated $0.10843284, not an invoice.
Planning and synthesis consumed 182,620 of 213,432 post-stop tokens (85.6%).
One sample per condition, fixed policy order, variable cache hits and explicit
dependencies limit the comparison.

**Reuse control.** In separate offline runs we replaced the stored credit with
17 [C1] and a matching digest. We observed 17 in the actual selective synthesis
request and 12 in both other requests. The scorer rejected the wrong input as
`invalid-finding` in both variants and withheld savings. Matching hashes do not
establish truth.

Recorded receipt, not reproducible from this checkout: [fixture edits, controls and per-call measurements](reviews/2026-12-14-pi-invalidation.json).

## Pi worker recovery

The harness for this pilot was removed after the decision; it last exists at commit `7dfe8ce9`.

`locker-workers-v3` ran the real Persona extension in Pi SDK sessions with a scripted
local supervisor using Pi's `read` and `delegate`. Workers had no tools. Two workers
analyzed the red and blue records; the pilot aborted the next supervisor turn and applied
a change; each comparison used a fresh fork of the same saved history. Two control forks
excluding `read` and `delegate` each rejected the tool at the host boundary with zero
worker requests. Restart repeated both analyses, prefix kept findings only until the first
change and selective kept each unchanged finding. Acceptance required exact current
findings, an exact final report **and** reviewer approval.

### Worker comparison · 2026-12-14

One trial per condition on Windows, Pi 1.10.0, Node 22.23.5, `openai/gpt-6.1-terra`.
The starting policy rotated across conditions. All nine reports passed the fixed answer key
and model review. Cells show **requests / worker tokens / estimated USD after interruption**.

| Changed input | Restart | Prefix | Selective |
|---|---:|---:|---:|
| Red (first) | 4 / 2,815 / 0.003003 | 4 / 2,815 / 0.003003 | 3 / 2,121 / 0.002265 |
| Blue (second) | 4 / 2,815 / 0.003003 | 3 / 2,121 / 0.002265 | 3 / 2,121 / 0.002265 |
| Neither | 4 / 2,811 / 0.002999 | 2 / 1,425 / 0.001525 | 2 / 1,425 / 0.001525 |

Counting setup too, changing red cost 4,203 worker tokens for restart and 3,509 for selective:
16.5% fewer rather than 24.7% fewer after interruption. Selective beat prefix only when the
first record changed. These tiny controlled trials do not predict general savings. The supervisor
was scripted, so this is not total interactive session cost, crash recovery or automatic
persistence of `flow`.

## Two-source recovery experiment

```sh
npm run evals -- --recovery
```

The offline `locker-invalidation-v8` pilot uses two temporary files, real Node processes
and the strategy SDK's `critic-loop` with deterministic workers. There are no provider
requests. The writer saves `red=7 [R1]` and `blue=4 [B1]`, then deliberately exits
with code 75 before synthesis. Five independent trials start from **that same
checkpoint**, not from the previous trial's result.

A fresh reader checks the simulated grants before opening the checkpoint, checks its
SHA-256 against the writer's receipt and reads both current sources. A saved finding
must match the source content, key, claim and snapshot format. A missing, duplicate
or mismatched finding needs recomputation. A denied grant stops the preview; a missing
or altered checkpoint file fails the experiment. The parent stays alive and removes
the temporary directory afterwards. These are fixture checks, not authentication,
real Pi permissions or crash recovery.

### Evidence invalidation

`stale` identifies work affected by a source change, not necessarily a wrong answer.
`priorDefects` separately grades the two captured claims and citations against the
current answer key. With `R2: 7`, locker 7 is still correct but the old citation is
not. With `R1: 9`, the ID still matches but the old locker number is wrong. In both
cases the red finding must be checked again. The selective run's `findings` show the
claim, digest and origin (`checkpoint` or `analysis`) actually used for synthesis.

| Trial | Current record changed | Defect in the original findings | Reusable | Restart / prefix / selective steps |
|---|---|---|---|---|
| `none` | Neither | None | Both | 4 / 2 / 2 |
| `citation` | Red → R2: 7 | Red citation | Blue | 4 / 4 / 3 |
| `claim` | Red → R1: 9 | Red conclusion | Blue | 4 / 4 / 3 |
| `both` | Red → R2: 9 | Red conclusion and citation | Blue | 4 / 4 / 3 |
| `second` | Blue → B2: 6 | Blue conclusion and citation | Red | 4 / 3 / 3 |

On 2026-12-14 all 15 reports matched the independent key. Restart reran both analyses.
Prefix kept only findings before the first changed source in red–blue order. Selective
kept either independent finding if still valid. Every method ran synthesis and review
anew, even without a change. The five trials took **20 / 17 / 14** post-stop steps
respectively. The six steps saved over restart and three over prefix were analyses,
not skipped reviews. These counts exclude initial capture, process and file I/O,
freshness checks and separate repair controls. They do not measure time, tokens or
monetary savings.

An intact digest can also describe an incorrect claim. A negative test supplies an
incorrect blue finding with an intact receipt. Restart corrects it, but selective
synthesis must deliver the supplied error to review and fail, not silently repeat
the blue analysis. The deterministic reviewer checks drafts against a hand-written
key. A wrong answer, redundant analysis or missing review fails the experiment.

The following controls use the `both` trial. Each round tracks open, added, fixed
and reopened defect IDs:

| Control | Expected observation |
|---|---|
| `repaired` | Both stale findings close on review two of a possible four. |
| `stuck` | Two rounds spent; the last draft and unresolved critique remain. |
| `regression` | A fixed claim breaks again while its citation is corrected. Review four approves the repair. |
| `blocked` | Identical rejected draft twice, in a four-round trial. The pilot cancels the loop and labels the outcome blocked. |
| `lateRepair` | Same drafts and budget, guard off. The third draft succeeds. |

The last pair is a counterexample to unconditional early stopping. The guard exists **only
in the experiment**. The production loop still requires explicit approval; it does not guess
progress from repeated prose.

This is not a persisted graph, a new capability of `flow`, or a model-quality comparison.
There is no arbitrary script replay or reuse of historical approvals.
