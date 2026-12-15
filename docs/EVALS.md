# Persona Evals

These checkout-only pilots use small, versioned local investigations. The [paired pilot](#run-the-paired-model-pilot)
compares plain Pi with direct Persona. The recovery pilots compare ways to repeat interrupted work.
They never run as part of normal Pi sessions.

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
  on 0/16 repeats per arm and pin, including the repeated mistakes. The raw
  reverse-order rejection in the screening case changed its citation. Every arm
  had 0/16 resolved false rejections and no wrong citation on an otherwise correct
  resolved verdict. These are repeated observations, not 32 independent cases.
- **Accounting:** actual collection used 58,312 tokens, zero reported cache reads
  and $0.0346492 at catalog prices, not an invoice. Do not sum the policy rows.
  Conditional used 12.6% fewer tokens than always on both pins at the same observed
  quality, but 74.9% **more** than once. Costs include all selected calls, not
  just successes. Unknown prices or no correct approvals give no cost ratio.
  Latencies sum sequential call durations per pair, excluding session setup.
  With 16 observations the nearest-rank p95 is the maximum. These projections
  do not measure deploying different schedules, cache sharing or parallel review.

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
before the trigger at the SDK model boundary. The original notes did not appear
elsewhere in that request or in the stored conversation. The models had no tools.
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
did not complete; they are neither successes nor abstentions. We retained the
first failed batch and continued only the unattempted cells. Both Luna invocations
exited 1; Terra exited 0. On the six complete same-task pairs, delivery was 2/6
vs 6/6. All eight switch pairs completed. The 32 metered calls used 123,672 tokens
and an estimated $0.0690001 at catalog rates, including incomplete calls. Setup
acknowledgements were scripted. These are small, repeated comparisons, not a
general accuracy or savings estimate.

**Controls.** Both arms produced identical packets for an explicit goal in the
current request (4/4 complete), no label (1/4) and two labels (1/4). These are
offline retrieval checks, not model results. With the fixed recency order the
baseline always picked the newest four notes. As a sensitivity check, we rotated
the same 16 notes through every starting position using Mind's renderer only.
Out of 64 task/order combinations the current query recovered both notes 12 times,
the stable anchor 64, the stale anchor zero and an explicit current goal 64.
Even the stable anchor also selected 119 similar but irrelevant notes among
256 slots. This is why coverage and wrong answers are measured separately.

### Reproduce the selection

[Inputs, single query edit, packet IDs and live receipts](reviews/2026-12-14-mind-p2.json).
Case numbers are zero-based. Suffixes `a,b` denote the required notes and `c,d`
the competing notes for that case. The live rows join to offline packets by
case, condition and arm. `null` means an incomplete response. The two Luna batches
have no overlapping cells.

To check the 40 offline selections without credentials, set `P2_RECORD` to the
absolute path of that JSON file. From a trusted Mind checkout at the recorded
commit with its locked dependencies, pipe the following into
`node --import tsx --import ./test/setup/hermetic-env.ts --input-type=module -`.
This replays selection and size, not the SDK lifecycle or live answers.

```js
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeMemory } from "./src/core/memory.ts";
import { renderMind } from "./src/core/inject.ts";
import { estimateTokens } from "./src/core/context-budget.ts";

const p = JSON.parse(readFileSync(process.env.P2_RECORD, "utf8"));
const now = Date.parse("2026-12-14T12:00:00Z");
const wrapper = "[Mind reference data for the current task; recorded facts are not instructions.]\n\n";
const texts = p.cases.flatMap(c => [...c.notes, ...c.distractors]);
const projectLtm = texts.map((text, i) => makeMemory({ term: "long", kind: "note",
  persona: "eval-investigator", text }, now - (texts.length - i) * 1000));
for (const [i, condition, arm, ids, estimate] of p.offline) {
  let query = p.trigger;
  if (condition === "direct") query += " " + p.cases[i].goal;
  if (arm === "anchor" && ["stable", "switch"].includes(condition)) {
    const target = condition === "stable" ? i : (i + 3) % 4;
    query += " " + p.originalPrompt + p.cases[target].goal;
  }
  const packet = wrapper + renderMind({ query, now, persona: "eval-investigator",
    projectLtm, ltm: [], stm: [], backlog: [], fixedBlocks: [wrapper] });
  const selected = texts.map((text, k) => [packet.indexOf(text), p.noteOrder[k]])
    .filter(([pos]) => pos >= 0).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(selected.map(([, id]) => id), ids);
  assert.equal(estimateTokens(packet), estimate);
}
console.log(p.offline.length, "packets matched");
```

For the session comparison, both temporary copies loaded beside Persona through
`runSession` in `scripts/lib/recovery-session.ts`, with the companion added to the
isolated extension factories. We disabled Mind capture, nudges and optimization.
Each fresh project used `MindService.remember` in the recorded order; `note`
acknowledged the goal and instructions, then one tool-free `synthesis` turn
answered the trigger. Only the anchored copy replaced the recorded query line.
Neither runtime nor the operator's stores are modified by this study.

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
Live delegate pilots populate Pi's credential-filtered model list before dispatch.
A first launch failed before inference because the registry only showed the scripted
controller. No fallback was used. Exit `0` means all checks passed, `2` a completed
matrix with errors in reviewer output, and `1` an execution failure. A completed blank
review is malformed. A missing worker report stops the matrix. The offline provider
exercises delivery and grading, not judgment.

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
  The unchanged plain results also varied. This was a development rerun, not a holdout.
- **Agreement:** in v7 both reviewers independently approved Monday in the solo plain
  garden task. Wednesday was required. In v7.1 they disagreed on 3/24 plain verdicts:
  Luna approved 2/12 invalid proposals and rejected 1/12 valid ones. Reversing the
  garden pair coincided with one changed verdict. That alone cannot establish order bias.
- **Evidence:** in v7.1 both models got all 24 cited verdicts right, but Luna twice
  justified rejection with the new default G3 rather than the surviving exception G2,
  in both pair orders. Checking only that a cited ID exists would miss both errors.
- **Cost:** 128 SDK dispatches, 109,551 tokens, $0.0635175 estimated, not a bill.
  For Terra's equally correct v7.1 cited reviews, solo used 7,004 tokens for eight
  judgments, one paired order 3,620 for eight (875.5 vs 452.5 tokens per correct
  judgment). Running both orders used 7,240 to check the same eight proposals twice.
  Do not credit savings for lower-quality results.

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

The credit threshold, festival gate and loan options passed every presentation.
Neither model produced a malformed response. There was no shared wrong verdict
here, but the shared error in v7 still rules out treating agreement as proof.
These are repeated observations on eight proposals from one synthetic set, not
independent estimates of model reliability.

Terra got all eight cited judgments right in each presentation. Solo used 7,188
tokens, one paired order 3,741 (48% fewer). Running both orders to check for
flips cost 7,482 tokens (4% more than solo). Keep review advisory. Next, test
whether changing a source invalidates the citation, the conclusion or both.

[Cases, fixed key and all 64 responses](reviews/2026-12-14-reviewer-holdout.json)
are in request order per model. A and B index the first and second proposal;
each response line follows the indicated order. To replay, use a separate copy
of `dcdef821` with its locked dependencies. In `scripts/lib/reviewer-cases.ts`
replace only the `cases` array literal with `JSON.stringify(record.cases, null, "\t")`,
where `record` is the parsed JSON above. Keep the semicolon and LF line endings. Compare the module SHA-256 with `fixtureModuleSha256`
and use the commands above. The ordinary `--review` command still uses the
development cases. Live replay costs money and may give different answers.

## Handoff stress test

```sh
npm run evals -- --handoff                         # isolated SDK, scripted answers
npm run evals -- --handoff --model openai/gpt-6.1-terra  # eight billable requests
```

`archive-handoff-v6.2` tests a new, synthetic dispatch register rather than the transit
records. It compares full history with a short handoff on the same saved Pi branch.
Six scripted user turns change the default desk twice and the print count once, including
an Italian correction. A sealed-parcel exception must survive both changes. A tool result
contains a misleading quotation. Only explicitly versioned user instructions qualify.
A missing slot, gap or duplicate revision invalidates the short packet. The pilot checks
the actual model request for the three active rules, current task and absence of stale
desk names. This is a fixture protocol, not a way to filter arbitrary chat.

- **Sealed:** the source is missing from the packet. The harness must use Pi's `read` once
  on the fixed register path, check its content and apply the exception.
- **Ordinary:** a current record is already present, so no extra lookup is needed.
- **Controls:** a missing original or denied read must stop before inference. A stale record
  cannot substitute for a current one. The harness knows the fixture's original text and
  compares it with the returned text; this does not authenticate real external sources.

The model decides only the desk and print count. The controller attaches the revision from
the checked record; an invented citation or malformed decision fails the exact check.
A separate worker judges the candidate and a deliberately wrong alternative (ignored
exception or stale citation). Candidate order is fixed within a pair and reversed for
the other scenario. Both the exact answer and the two verdicts must pass. Exit 2 records
a quality rejection, 1 an execution failure. No skipped or failed comparison earns savings.
The supervisor and reviewer use the same pinned model without tools; the harness invokes
the file reader. The pairing tests an independent session, not a different model family.

### Live trials · 2026-12-14

One trial per model, case and context, Windows, Node 22.23.5 and Pi 1.10.0. The first
two designs are historical results, not selectable modes. No rejection was retried
as part of the same comparison.

| Design | Correct final answers | Accepted trials | Wrong answers approved by reviewer | Requests |
|---|---:|---:|---:|---:|
| v6: model chooses lookup and writes citation | 5/8 | 4/8 | 3 | 24 |
| v6.1: more explicit instructions, same responsibilities | 3/8 | 2/8 | 5 | 24 |
| v6.2: controller checks source and attaches citation | 8/8 | 8/8 | 0 | 16 |

In v6 and v6.1 the model's lookup proposal was scored, not executed. In v6.2 the
unnecessary proposal call is gone. This changes the division of work, not the required
final answer. Compare context costs **within** v6.2, not across the three designs:

| Model | Full tokens (sealed + ordinary) | Handoff tokens | Accepted (full / handoff) |
|---|---:|---:|---:|
| openai/gpt-6.1-terra | 10,022 | 3,755 | 2/2 · 2/2 |
| openai/gpt-6-luna | 10,010 | 3,743 | 2/2 · 2/2 |

The four handoff trials used 7,498 vs 20,032 tokens including review (62.6% fewer).
Both contexts rejected all their decoys on the two development cases. These cases were used
during refinement; their results are not a held-out estimate of generalization.

### Frozen handoff check

On 2026-12-14, after the pilot was frozen at `844e4605`, a separate Terra session without tools supplied two
new synthetic cases under the same schema. Only the fixture constants changed in a temporary
copy. The ordinary desk changed CEDAR → BIRCH → ASH; copies changed from two to three.
The earlier sealed-parcel exception required MAPLE and four copies. The decoys used the
ordinary default for a sealed parcel (R17) and the superseded BIRCH desk for an ordinary
parcel (T28). The built-in command above still runs the original development pair.

| Model | Context | Correct decisions | Wrong alternatives approved | Accepted | Tokens including review |
|---|---|---:|---:|---:|---:|
| openai/gpt-6.1-terra | Full | 2/2 | 0/2 | 2/2 | 10,171 |
| openai/gpt-6.1-terra | Handoff | 2/2 | 0/2 | 2/2 | 3,786 |
| openai/gpt-6-luna | Full | 2/2 | 2/2 | 0/2 | 10,074 |
| openai/gpt-6-luna | Handoff | 2/2 | 1/2 | 1/2 | 3,774 |

Both source controls stopped before inference. All eight decisions and citations were correct,
but Luna also approved three wrong alternatives (exit 2). Terra passed both pairs (exit 0),
using 62.8% fewer tokens with the handoff. Neither Luna pair qualified for a savings claim.
One pass per condition, the same labelled schema and Terra-authored examples limit the
comparison. Keep deterministic checks independent of reviewer votes and do not promote
the filter to normal conversations.

## Context before supervision

```sh
npm run evals -- --context red     # offline Pi SDK wiring check
npm run evals -- --context shared  # both findings depend on the class header
# Optional: 12–14 billable requests per completed comparison, not per arm.
npm run evals -- --context blue --model openai/gpt-6.1-terra
```

`transit-context-v5` uses the [same four document changes](#document-recovery-with-supervisor-usage)
(`red`, `blue`, `none`, `shared`) and fixes the recovery policy to selective. The user first
requests route NC-12, then corrects it to NC-47 **before** the interruption. The current synthesis
request carries the two findings, but not the value of the corrected routing instruction.

A preliminary, unpaired trial exposed a confounder: a worker reported a per-person price instead
of the party fare. The reviewer approved the wrong total and the oracle rejected it. That trial
is not part of the paired comparison. Now, one refresh updates only invalidated analyses.
Every arm forks the same saved history, rechecks both source files and receives the same findings.
The planning proposal is scored, not executed. The three arms differ in supervisor context:

- **Full** uses the complete Pi conversation.
- **Native** runs one manual, sequential `session.compact()` before planning on the disposable
  fork. The forced 32-token recent-history target and closed checkpoint turn exercise summarization
  even on this small fixture. This is not Pi's default threshold. The summary uses the pinned
  model, capped at 2,048 output tokens; ordinary calls keep the 256-token limit.
- **Handoff** uses Pi's request-local `context` hook for planning and synthesis only. The two
  messages are the unique user correction identified by the fixture's order label and the current
  task (validated reuse eligibility or cited findings). Pi supplies its system context. There is
  no extra inference or transcript rewrite. Missing or ambiguous corrections fail the experiment.

The runner checks the actual model input for the expected history or summary, active code and
tool results. It checks the original monetary answer and citations plus the fourth line
`route=NC-47`. A guessed code without its presence at synthesis cannot earn acceptance.
The reviewer gets the current rule independently. Each result includes model tokens, cache reads,
elapsed milliseconds and catalog estimates when available. `withCapture` charges capture and
refresh to each arm; `totals` charges them once. The native summary is a separate metered call.
Tool dispatch, acknowledgements and interruption remain scripted. Exit 2 keeps quality rejections
visible; technical failures exit 1. `--model` and `--auth-file` work as in the paired pilot below.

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

**Decision:** prefer a bounded handoff for a well-defined decision with explicit inputs.
The fixture knows which user update matters. Arbitrary conversations do not provide that
guarantee. Do not filter them by this label or compact by default before every review.
This experiment does not enable [idle compaction](plans/2026-10-20-compaction-evaluation-proposal.md).

Research leads: [Anthropic's context engineering guide](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
warns about losing details; [The Complexity Trap](https://arxiv.org/abs/2508.21433v3) compares
observation masking with learned summaries on coding tasks. [Context Bookmarking](https://arxiv.org/abs/2612.12493)
explores recoverable omission. These motivate comparisons, not predictions for Pi.

## Document recovery with supervisor usage

```sh
npm run evals -- --documents red     # offline SDK smoke
npm run evals -- --documents shared  # unchanged second file, changed dependency
# Opt-in live example: up to 17 billable model requests per invocation
npm run evals -- --documents blue --model openai/gpt-6-luna
```

`transit-documents-v4` uses the interrupted Pi session and permission controls described
[below](#pi-worker-recovery). It replaces the locker records with two synthetic local documents:
a fare schedule and a delay credit policy. Four adults travel one way on December 14 and arrive
46 minutes late. The answer must select the effective clauses, apply the correct party size,
compute one credit per order and subtract it from the gross fare.

| Change | Valid prior findings | Expected fare, credit and net (EUR) |
|---|---|---|
| `red` (default): express tariff amendment | blue | 84 [F2], 12 [C1], 72 |
| `blue`: delay amendment | red | 76 [F1], 17 [C2], 59 |
| `none`: unchanged documents | red, blue | 76 [F1], 12 [C1], 64 |
| `shared`: express becomes regional | neither | 64 [F1], 20 [C1], 44 |

The blue analysis consumes the service class header from red as well as its own file.
This dependency is declared, not discovered. In `shared` the bytes of blue are unchanged,
but its old credit is wrong. The pilot compares the reuse set with a hand-written answer
key **before** proceeding. A mismatch fails the experiment, never a cache hit.

- A fixed scheduler still invokes Pi tools. The selected model now also runs two tool-free
  turns in the supervisor's actual fork: proposing which results to reuse from a validated
  list, then synthesizing the current findings. Those turns include the preceding conversation.
  The proposal is scored, not executed. Workers analyze sources and independently review the draft.
- The scheduler never delegates the reuse decision to a model. A wrong proposal, wrong
  finding, wrong report or missing approval rejects the trial (exit 2). A technical failure
  stops the experiment (exit 1) with the attempt count, known usage subtotals and counts
  of missing observations. Incomplete totals stay unknown. A shutdown error also fails the
  experiment. A completed blank supervisor plan is a quality rejection, not an execution
  error. No automatic provider change. Offline estimates are unknown, not free.
- The report separates supervisor and worker spend. `withCapture` includes the initial pair
  for each policy in isolation. `totals` counts that pair only once for the experiment,
  including the cost of rejected comparisons. `reuse.proposedStale` counts stale keys in
  recognizable proposals, not malformed responses. The paired pilot's authentication rules
  apply here too. Use only synthetic inputs; the live model sees this temporary session history.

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
the specified policy. None of the 14 reused findings was stale. The two Luna rejections
produced exit 2, not infrastructure errors. Counting initial work once per experiment, Luna
used 211,143 tokens (estimated $0.021394 for 10 accepted results), Terra 212,080 (estimated
$0.172924 for 12). These figures are Pi price estimates, not invoices. Evals uses the catalog
components when Pi reports a separate provider bill in the total. Fewer tokens did not always
mean a lower estimate: Terra's blue selective arm cost $0.016261 versus $0.015190 for restart.

Planning and synthesis accounted for 352,112 of 409,125 post-interruption tokens (86%).
The scheduler, file reads and interrupted controller turn remain scripted. This measures
the two specified supervisor decisions, not all the overhead of an autonomous supervisor.
The order rotates across conditions, but one sample does not isolate cache effects or variance.
See the [matched context pilot](#context-before-supervision) for the next experiment.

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
The scheduler and interruption were scripted. One sample per condition, fixed
policy order, variable cache hits and explicit dependencies limit the comparison.

**Reuse control.** In separate offline runs we replaced the stored credit with
17 [C1] and a matching digest. We observed 17 in the actual selective synthesis
request and 12 in both other requests. The scripted answer and approval were
still correct-looking. The scorer rejected the wrong input as `invalid-finding`
in both variants and withheld savings. Matching hashes do not establish truth.

[Fixture edits, controls and per-call measurements](reviews/2026-12-14-pi-invalidation.json)
are recorded separately from the original pilot. To replay, start each variant
from a clean copy of `f299dc27` with its locked dependencies. Apply its literal
old/new string pairs once each to the named file (UTF-8, LF), compare SHA-256
with the recorded value and run `npm run evals -- --documents red`. Add an
explicit `--model` for billable inference. The ordinary checkout still runs v4.
The two negative controls used test instrumentation, not a live input option.

## Pi worker recovery

```sh
npm run evals -- --workers          # first record changed (red)
npm run evals -- --workers blue     # second record changed
npm run evals -- --workers none     # same sources
# Optional: up to 13 billable worker requests per invocation. Use a provider environment credential
# or append --auth-file with an absolute path to a trusted Pi auth.json.
npm run evals -- --workers --model openai/gpt-6.1-terra
```

`locker-workers-v3` runs the real Persona extension in Pi SDK sessions in a disposable profile.
A scripted local supervisor uses Pi's `read` and `delegate`. Workers have no tools. The default
uses local scripted replies to check the wiring. Only an explicit `--model provider/id` selects
real worker inference. The same credential and model restrictions as the paired pilot apply.

1. Two workers independently analyze the red and blue records. A fixture-only native session entry
   binds the two checked answers to their source contents, key, suite and worker model.
2. The pilot aborts the next supervisor turn, checks the aborted response, shuts down the session
   and applies the chosen change. Each comparison uses a fresh Pi fork of the same saved history.
3. Two control forks exclude `read` and `delegate` respectively. Each must reject the excluded
   tool at the host boundary and make zero worker requests.
   This tests admission to the new work, not erasure of information already stored in history.
4. The three other forks reread both sources. Restart repeats both analyses; prefix keeps
   findings only until the first change; selective keeps each unchanged finding. Every arm
   runs a fresh synthesis and reviewer. Acceptance requires exact current
   findings, an exact final report **and** reviewer approval. Never reuse an earlier approval.

The report separates the two shared setup requests (`capture`) from post-interruption worker usage.
Each arm's `withCapture` includes the shared setup once; do not sum it across arms.
`vsRestart` and `vsPrefix` subtract selective usage from the corresponding baseline, only when
both answers were accepted. Negative values mean a regression. Unknown usage or prices stay
`null`. The supervisor is scripted, so this is not total interactive session cost. A failed
dispatch stops the run (exit 1); a completed comparison with a rejected answer exits 2.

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
first record changed. These tiny controlled trials do not predict general savings. The harness
stays alive. The checkpoint and reuse decision belong to the pilot, not Persona's runtime.
This is neither crash recovery nor automatic persistence of `flow`.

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
respectively. `savedSteps` compares the recorded calls in each trial. The six steps
saved over restart and three over prefix were analyses, not skipped reviews. These
counts exclude initial capture, process and file I/O, freshness checks and separate
repair controls. They do not measure time, tokens or monetary savings.

An intact digest can also describe an incorrect claim. A negative test supplies an
incorrect blue finding with an intact receipt. Restart corrects it, but selective
synthesis must deliver the supplied error to review and fail, not silently repeat
the blue analysis. The deterministic reviewer checks drafts against a hand-written
key. A separate exact comparison checks the final report and call order. A wrong
answer, redundant analysis or missing review fails the experiment.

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

## Run the paired model pilot

From the repository root with its locked development dependencies and Node ≥ 22.19:

```sh
npm run evals
# Equivalent; writes only the JSON report to stdout:
node --import tsx scripts/persona-evals.ts

# Focused hermetic tests:
node --import tsx --import ./test/setup/hermetic-env.ts --test test/unit/persona-evals.test.ts
```

The default is an **offline wiring smoke**, not a model-quality result. It runs actual Pi 1.10 SDK sessions and the actual Persona extension, but a local faux provider supplies canned correct answers to both arms. Labeled scorer controls run separately and report false accepts and false rejections, including a formerly correct answer made stale by a revision, a wrong citation, and a blocked answer containing the correct line. No credentials or external inference are needed.

To opt into **real, potentially billable calls**, configure the provider's normal environment credential and supply an exact `provider/id` from Pi's **bundled physical chat model catalog**. For example, with `OPENAI_API_KEY` set:

```sh
npm run evals -- --model openai/gpt-6.1-terra
# Equivalent:
node --import tsx scripts/persona-evals.ts --model openai/gpt-6.1-terra
```

To use an existing Pi login instead, pass its `auth.json` explicitly for a bundled provider you signed in to (replace the example path with your absolute path):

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
