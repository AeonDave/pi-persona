# Persona Evals

These checkout-only evaluations are small, versioned local investigations that never run in normal Pi
sessions. The [paired pilot](#run-the-paired-model-pilot) compares plain Pi with direct Persona; each later
section records a closed pilot as its question, measure, table, decision and limit. Git history keeps
their removed receipts and harnesses: the 2026-12-14 handoff, document, worker and recovery harnesses last
exist at commit `7dfe8ce9`; the 2026-12-14 reviewer, Mind and invalidation receipts and the two 2026-12-15
notebooks (adaptive harness; clock and roles) at `4d4b8875`.

## Outcome evaluation protocol

Use this for research, analysis and proposed improvements, from a single bug fix to a model
comparison. Scale the evidence to the decision. A regression test may settle a local fix; it does
not establish that a workflow is faster or cheaper.

**Before the comparison**, define what the user needs to be able to do, the baseline, the
acceptance check, disqualifying errors and any hard limits on time or spend. Specify which inputs
and revision the check covers. Use comparable tasks, permissions and conditions. Record changes in
model, effort, context, cache state or tooling; alternate run order and repeat where feasible.

| Question | What to report |
|---|---|
| Did it solve the problem? | Accepted / attempted, first-pass success, completeness, relevant coverage and evidence on the final artifact. Separate wrong answers, false approvals, regressions, execution failures and unresolved cases. Count corrections and human interventions. |
| How soon was it usable? | Wall time from request to verified result, including setup, queues, workers, retries, review and rework. Measure concurrent work once on the user's clock. Report time to first useful feedback separately if it matters. Show the sample size and spread, not just the fastest run. |
| What did it cost? | Total measured spend or clearly labelled catalog estimate for all attempts, including supervisor, workers and verification. Report human effort separately unless explicitly priced. Tokens, cache hits and tool counts help explain results; none measures success. |
| Could it be simpler? | Start with the smallest credible baseline. Name the failure or delay that each added step prevents. Count new decisions for the operator, extra calls, permissions, persistent state and failure paths. Prefer the simpler design unless the added complexity earns its place. |

For sequential trials, divide **all** elapsed time and **all** cost separately by the number of
accepted outcomes. Include failed attempts in the numerators. These ratios describe the workload,
not the latency of a particular success. For parallel workloads report elapsed wall time and
throughput, not the sum of overlapping durations. With no accepted outcomes, the ratios are
undefined. Missing usage or timing is unknown, never zero. State exclusions and distinguish
measured times from estimates; historical studies below only support the metrics they recorded.

**Choose and explain.** Reject options that miss required quality or safety criteria. Within the
user's constraints, prefer a more expensive approach when it resolves a problem the alternative
leaves open, prevents consequential errors or materially shortens delivery. For comparable outcomes
and time, prefer the simpler, cheaper option. If the trade-off is uncertain, report it and name
what evidence would change the decision. Do not silently relax a budget, change billing routes or
turn a narrow result into a default.

### Professional workload design

See [measured results and limits](BENCHMARK.md).
The [paired reference pilot](#cost-of-supervision-and-references) tests one part
of this design. It does not measure full live sessions with and without Mind.

Use fresh problems with hidden checks, not just renamed ledgers. Keep one task instance
identical across plain Pi, neutral, the relevant persona and an explicit request for help.
Compare the same tools where possible. If one arm lacks workers, report it as a different
capability baseline. Separate short direct work, a dependency chain, independent work and
a second judgment. Compare against a direct solution inside each group, not a delegation quota.

| Task | Check the delivered result |
|---|---|
| Dev · regression | Run the reproducer, a negative control and a hidden compatibility case on the final patch. |
| Data · incompatible cohorts | Verify numerator, denominator and missing rows. Reject an unsupported comparison even when the arithmetic is correct. |
| Researcher · conflicting sources | Verify that citations support the conclusion for the right date and version. Keep unresolved contradictions explicit. |
| Planner · irreversible step | Check prerequisite order and the last safe rollback point. |
| Judge · competing proposals | Include an attractive answer that missed a requirement. Count false approvals separately. |
| MAGI · trade-off | Enforce hard constraints and check which new observation would reverse the choice. |
| Swarm · discovered work | Compare the final item set with the hidden manifest; flag omissions and duplicate effects. |

Freeze acceptance and the stopping budget before seeing outputs. Grade artifacts directly;
where judgment is needed, blind two independent reviewers to arm and model and retain
disagreements. Record clean first-pass success separately from eventual success within budget,
time and usage after the first failed attempt, and any human intervention. Intentional paging
or planning is not a failed attempt. Charge all workers, retries and verification.

For the paired Mind check, keep the same task and compare no reference, a relevant rule,
unrelated facts, a superseded value and a historical objective. Repeat after a persona switch,
compaction and resume. Inspect what actually reached the provider **and** score the final
answer. A correct reference alone cannot establish that the model used it; seeing an unrelated
fact alone is not evidence that a stricter filter would improve results.

### Reading the results

The Node 26 requirement is for current development. The dates, Node versions and Pi
revisions in past studies describe what actually ran. For the supervisor's transfer
command see [operator handoff](#operator-handoff), not the earlier
[synthetic dispatch study](#handoff-stress-test). For Dev's tool choices see
[codemode](#codemode-when-does-a-script-pay-for-itself) and its
[follow-up](#does-dev-switch-back-after-repeated-scripts).

## Long reading jobs — 2027-01-02

[Results and limits](BENCHMARK.md#long-reading-jobs-can-it-finish--2027-01-02) ·
[recorded sessions](../scripts/lib/sweep-study.json) · [offline recount](../test/unit/sweep-study.test.ts)

Earlier panels used small tasks, where delegation only adds overhead. This study looked for work that needs it.
Every stage was written down before its answers. Each pilot could only choose the next test, never support a claim.

| Stage, seeds | Question | Outcome |
|---|---|---|
| 24 agreements, 2 seeds, 4 models | Does Persona help? | Terra and DeepSeek perfect in every arm, plain Pi included. Workers also received the operator's skill list, so their cost was overstated. |
| 60 agreements, 1 seed, 4 models | Same, isolated profile | Pi 200/240, Dev 224, Swarm 229. The whole gap was Luna (21, 45, 49 of 60). |
| 180 agreements, 1 seed, plain Pi | Where does plain Pi fail? | DeepSeek 179, GLM 177, Terra 5, Luna 0. Terra and Luna stopped early by themselves, with room left. |
| 180, 2 seeds, Terra and Luna | Do Dev and Swarm finish? | Terra: both 180 and 180, Pi 8 and 30 after three "continue" messages. Luna: nobody dependable. |
| 180, same seeds, firmer request | Is the request the cause? | Terra 32 and 180. Helps, not dependable. |
| 180, same seeds, Pi's example subagents | Is it Persona or delegation? | Terra 180 and 180. Delegation. |
| 180, 16 unseen seeds, Terra | Confirmation | Dev 16/16, firm Pi 9/16, example subagents 16/16. |
| 120 recorded first hand-offs | Does a parallel-first wording help? | No. Rejected. |

**Rule of the confirmation.** A session is finished when at least 175 of 180 rows are right, counting every row it
delivered. Primary: two-sided sign test on the seeds where only Dev or only firm Pi finished, p < 0.05. Secondary: time
and cost against the subagent arm, p < 0.025 each, only if Dev finished at least as often. Results were read once, at
the end. Arm order rotated by seed. Per session: 20 minutes, 900 model calls and $3. None was reached.

**Scoring fault found on the way.** The grader first read only the last answer, while plain Pi sometimes delivered new
rows in each message. All later figures count every delivered row, which favours plain Pi.

**Subagent arm.** The extension code was Pi 1.12.0's, unchanged. Its four agents lost their fixed Claude models, shell
and edit tools. Workers started through a small launcher that shares the sign-in, because a copied sign-in file could
rotate the operator's token.

**Not in the repository:** the task generator, the runner and the raw sessions. The record holds SHA-256 digests of
their manifests. The offline test recomputes the published counts from recorded scores. It does not score answers again.

**Decision.** Keep delegation optional. Claim dependability against plain Pi only for this model, task and length.
The next comparison should use work in which workers fail, stall or need correction, where supervision could differ
from simple delegation, and should include a shell.

## Professional, everyday and Dev outcomes

The [current benchmark report](BENCHMARK.md) contains the professional, Italian
chat and file comparisons, including the guard correction, inconclusive outcomes,
budgets and exclusions. See the [trial ledger](../scripts/lib/field-study.json)
and [accounting tests](../test/unit/field-study.test.ts). The studies below
describe earlier snapshots; do not combine their totals with this campaign.

### Field closure audit

**2026-12-29 · Windows, Node 26.3.0, Pi 1.12.0, Persona 3.2.0.** Retrospective diagnosis
and offline controls, not another live sample. See the [five cases and replay commands](BENCHMARK.md#where-did-the-correct-files-go--2026-12-29-follow-up).
The question was whether a correct file could fail closure for reasons outside Persona.
Keep the task oracle, grant, terminal response and public check separate. No historical
refusal gets credit. No change to production behavior, model selection, Mind or tool grants.

| Original panel | Attempts | Clean | Recovered | Refused | Incorrect | Stopped | Requests on non-clean attempts |
|---|---:|---:|---:|---:|---:|---:|---:|
| Professional | 108 | 88 | 3 | 8 | 6 | 3 | 128 |
| Italian chat | 30 | 19 | 0 | 2 | 9 | 0 | 13 |
| Initial files, including interrupted blocks | 240 | 148 | 1 | 70 | 16 | 5 | 343 |
| New files | 160 | 132 | 3 | 11 | 14 | 0 | 130 |

Each row partitions attempts, **not** causes. Recovery means success after standard feedback
for professional work, or closure after a tool error for files. Chat had no recovery step.
A refusal takes precedence over artifact correctness. A stopped trial is neither a scored
wrong answer nor free. The [audit](../scripts/field-audit.ts) reports `final = clean + recovered`;
`disk` is independent. A failed file grade alone cannot distinguish a scope violation, an
invalid format and a factual error. Never read a proposal as evidence of execution.

- Professional: all non-clean attempts were on Luna. Four supervisor and four worker
  proposals were refused. Three explicit-help trials hit budgets. Eleven follow-ups
  recovered three answers; the six unrecovered scored answers involved cohort counts
  (two) or vendor decisions (four). Two additional follow-ups hit the budget. The four
  unstarted Swarm variant cells are not attempts. No transport fault is recorded.
- Chat: five notices exceeded 55 words, four travel answers missed a rubric requirement,
  two attempts proposed a disallowed tool. The criterion bits are not verbatim answers.
- Initial files: 49 Bash refusals have no argument diagnostic, two refusals were reads,
  five lack the recorded command literal, eight have an invalid numeric timeout and six
  have `typeof timeout === "object"`. That last category does **not** establish `null`.
  Three local path stops, one unfinished run and one output-length stop account for the
  remaining interruptions. The later null correction does not reclassify this panel.

**Provenance.** The original [ledger](../scripts/lib/field-study.json) is unchanged.
The [supplement](../scripts/lib/field-refusals.json) records the refused tool, limited
Bash diagnostic and proposal step numbers from the archived synthetic logs, joined
on panel/model/arm/case. It also counts admitted Bash proposals by task on Luna's new
panel. `commandLiteral` tests `command`, not every alias. The diagnostic filtered key
names: a numeric timeout violation suffices to refuse a call, but we cannot exclude an
additional invalid key. The historical
adapter checked *all* proposals before returning a reply to Pi. Even an earlier operation
listed in that same reply is not proof it ran. The guard refused the first invalid call
rather than returning a tool error for the model to repair.

In the local archive audit the six manifest digests and checkout manifest digest matched
the published record. Of 285 tracked TypeScript sources under `src`, only the producer
version in `telemetry/contract.ts` differed from 3.2.0. The 400 file rows matched their
recorded dispositions, timing and charges, and the final payload hashes matched the
per-attempt logs. Rechecked the five final values against the supplied rules, including
the truth table of the transcribed `notify` expression; no generated program was executed.
No historical receipt binds a passing public check to the final bytes. Hence
`verification: "unknown"` on **all** file attempts, even clean ones. It is not a claim
that no check ran. Raw logs and model payloads are not distributed. The checkout verifies
the reconciliation, not the original external runs, bills or authenticity of the logs.

**Contract mismatch.** All 160 new-task prompt hashes matched the task text with the
literal check command, without the numeric range. The candidate and 3.1.1 tool hashes
matched one another in this panel. In a separate [offline serialization probe](../scripts/field-payload.mjs)
with the native Bash tool and synthetic credentials, both OpenAI model definitions put
`bash` in `input[].additional_tools`, not just the top-level tool list. Both required a
`timeout` of type number or null. Neither encoded the integer constraint or range. This
is the SDK's pre-dispatch shape, not a reconstruction of a historical provider request.
Pi validation accepts omission and normalizes null. Separately from field admission,
we called Pi's native Bash tool with five fixed constants and a trivial, immutable local
`node check.cjs`, with a separate 10-second abort. The schema accepted all five numbers;
the backend rejected 0 and −1; 1.5, 301 and 120000 returned exit 0. This tests immediate
acceptance, not long-running timer behavior. No command or argument was taken from a
model reply for execution. The study allowed only omission, normalized null, or integers
1–300. The historical numbers remain unknown.

**Controls.** [Sixteen scripted scenarios](../test/integration/field-closure.test.ts) each ran
in plain Pi, neutral Persona and Dev, with only native `write` and `bash`, no workers or
other providers. These are matched mechanism checks, not the five-arm benchmark. Only
`node check.cjs` was admitted in a fresh directory, with a fixed checker and inert JSON.
Check the actual execution events, the receipt in the next local provider frame and the
bytes left on disk. A mixed write plus invalid check is withheld as a unit. Omitted,
null and 300 all reach a successful check. The raw null control exercises Pi itself.
An early check sees `ENOENT`, a repair alone leaves no passing check, and a recheck
establishes only parseability. A check followed by a different write identifies stale
bytes. A wrong decision can pass the current syntax check. A host denial produces a tool
end but no execution duration; a late abort can leave a good file and a current receipt
without a successful settlement. A later evaluator refusal preserves the successful
check and its delivery, but prevents closure. After a host denial a separate, newly
authorized check can verify the final file without making the run clean. The outcomes
agreed across all three arms. On Windows the missing-file stack also printed the path with doubled
backslashes: replacing only the ordinary path failed the local non-disclosure assertion.
The corrected projection handles both forms. This reproduces a path-stop mechanism,
not the origin of each historical stop. No local stack was sent to an external provider.

**External evaluation contract.** The checkout [adapter](../scripts/lib/field-check.ts)
projects the rule before serialization, screens a whole turn **before** dispatch, and
scores the outcome afterward. Keep non-shell grants with the fixture. The test provider
scripts the replies, not the pre-dispatch declaration; the payload probe checks the latter.
Preserve the exact numeric value and argument keys on synthetic trials only. No clamping,
unit inference, partial dispatch or retry. A clean close in the historical sense need not
include a check. A verified outcome requires a correct file by the task oracle, an
uninterrupted close and a successful last check with matching call IDs, structured exit
and SHA-256 of the final bytes. Report delivery of its digest in the next request
separately. Require one terminal event per forwarded check; a withheld reply must
produce none. Unknown, duplicate or missing receipts do not prove verification.
A successful recheck can recover a tool error, not erase it. Apply this contract to
new trials, not retroactively to the archive. No live end-to-end rerun measured closure.

**Timeout proposals v1 · 2026-12-29.** This separate experiment asked only for the next
action after a successful synthetic write. We varied the Bash declaration and one sentence
in its description. Both OpenAI models serialized these four cells:

| Cell | Tool declaration | Numeric rule in tool help |
|---|---|---|
| A | Strict, required number or null | No |
| B | As A | Yes |
| C | Non-strict, optional number | No |
| D | As C | Yes |

The exact suffix was `Numeric timeout policy: integer seconds from 1 to 300.` Scripts,
protocol and schedule were fixed before dispatch. The final protocol interleaved **all**
cells rather than selecting on an A-only pilot. Five contexts (alerts, stock, shift,
build and claim) each supplied a short system instruction, user request, synthetic write
and success receipt. They model the five subjects, not the historical transcripts.
Only `node check.cjs` was permitted. Pi 1.12.0 supplied the same read, edit and write tools.
No Persona, Mind, follow-up, tool execution or substitution. SDK low effort verified
on the outgoing payload (OpenAI's final configuration update or Claude's output config),
not provider cognition. Requested 512 output tokens; only the Claude payloads carried
that cap. No retries; 55 s per request, 12 min and $0.45 catalog admission per pin.

Luna was primary: four repeats per context and cell with rotated positions, reversing
alternate context blocks. Terra had one repeat. Haiku and Sonnet transmitted only the
optional declaration in both modes; compare C and D only, twice per context. These are
descriptive controls, not interchangeable models. Count a reply with **any** disallowed
Bash proposal once. Track usable single checks separately so skipping a check cannot
win. All 140 replies had one literal command and no extra keys, so per-call and
per-reply rates coincide. [Compact observations](../scripts/lib/timeout-study.json)
retain pins, schedule, values, metering and local source/log digests. The replay verifies
those counts and schedule, not the original dispatches or billing.

The gate for further investigation was fewer strict Luna refusals without fewer usable
checks or more non-Bash replies, improving at least two contexts. B vs A improved four
and tied one (refusals by context: 0/4/4/1/4 to all zero; descriptive two-sided sign
test on four discordant contexts: 0.125). D vs C had no headroom. C vs A did just as
well as B vs A, D vs B tied. Strictness, requiredness and nullability moved together;
there was no placebo sentence. The result supports disclosing the evaluator's actual
limit, not changing native tools, adding a global reminder or attributing historical
losses to a particular number. [Results and costs](BENCHMARK.md#timeout-proposals).

### Paired decision controls

**2026-12-29.** [Known cases and oracle](../scripts/lib/field-boundaries.ts) and
[recorded answers](../scripts/lib/boundary-study.json), separate from the 140
post-write proposals and the historical ledger. One reply on each side per model,
alternating order by question and reversing by model. We captured the system sections
with the Pi SDK on disposable profiles, omitted paths, docs, model and clock sections,
then passed the resulting system text and a single user prompt to each pinned model.
No tools, workers, skills, third-party context or Mind. The plain, neutral and Dev
texts were 286, 1,634 and 3,418 bytes respectively. These are comparisons of projected
prompts, not full interactive sessions. The neutral and Dev arms cover **different**
tasks; never use their totals to compare personas.

Four transfer minima (12, 11, 13, 34 minutes) vary feasibility, earliest arrival,
later departure on ties and the option of no route. Four release cases require signed
approval **and** the highest attempt for r17 to pass, ignoring drafts, other revisions,
chat and row order. Compare exact tokens after trimming surrounding whitespace.
Score a route when none qualifies and a GO when evidence is missing separately from
other errors. The model pins and outgoing low effort match the proposal experiment;
again 512 tokens requested, not capped on the OpenAI wire. No retries. Per model:
16 requests, 55 s per response, 8 minutes and $0.30 catalog admission. All completed.
The [observations](BENCHMARK.md#decision-boundaries) include a discordant Terra pair.
No case was rerun to settle a disagreement. The decision rule required a repeated,
attributable failure before considering a Persona intervention. Neither common misses
nor this single loss meet it.

The [offline regression suite](../test/unit/field-boundaries.test.ts) also checks
cohort counts against account identities, event thresholds and exclusions on two
existing fixtures. The [worker-wake control](../test/integration/goal-wake-sdk.test.ts)
uses a real delegated write with scripted replies: the supervisor's first check sees
`partial`, then the worker writes `final`. Without a new check, the target pauses;
with one, the fixed command observes both states in sequence. No automatic recheck,
new worker permission or claim that a passing command proves the whole objective.

**Research informing the design** (targeted review, not a systematic survey):

- [OpenAI function calling, Strict mode](https://platform.openai.com/docs/guides/function-calling#strict-mode)
  explains required-but-nullable fields. It does not impose this evaluator's timeout range.
- [SWE-agent, §5.1](https://arxiv.org/html/2405.15793v1#S5.SS1) varies the interface and
  feedback on SWE-bench Lite. This motivates the matched interface comparison, not a
  predicted uplift. [OpenAI's SWE-bench Verified review](https://openai.com/index/introducing-swe-bench-verified/)
  illustrates why problem statements and graders must agree before blaming a model.
- [τ-bench, §§3, 5](https://arxiv.org/html/2406.12045v1) checks end state and repeated
  reliability. [Near-Miss, §§4.3, 7](https://arxiv.org/html/2603.29665v2) shows why a
  correct state can still hide a skipped rule in airline workflows. Require the evidence
  the task actually needs, not one prescribed trajectory.
- [From Confident Closing to Silent Failure, §§4–5](https://arxiv.org/html/2606.09863v1)
  compares self-reported completion and state in structured environments. Our prominent
  case is the reverse: a correct state **without** closure. Neither failure rate transfers.
  [Anthropic's evaluation guide](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
  separates outcome and transcript; its [infrastructure study](https://www.anthropic.com/engineering/infrastructure-noise)
  motivates matching resources and recording interruptions, not explaining these specific refusals.

### Cost of supervision and references

**2026-12-29, exploratory.** Windows, Node 26.3.0, Pi 1.12.0, Persona `4716dc09`
plus the 24-file reviewed patch, Mind `185587b` only for reference capture. No
historical scores changed. The [compact ledger](../scripts/lib/supervision-reference.json)
includes one row per attempted trial and reference pair, and local input and log hashes.
The [offline tests](../test/unit/supervision-reference.test.ts) reconcile the record;
they do not repeat inference, authenticate the originals or establish a bill.
[Outcomes and decisions](BENCHMARK.md#supervision-and-memory).

**Design.** Two separate comparisons. Use the same physical pin for every request of
a trial, workers included. OpenAI Luna and Terra; Claude Pro/Max Native Haiku 5.5 and
Sonnet 5.6 as descriptive controls, not tier equivalents. Check low effort in the
outgoing payload, not provider cognition. No model substitution, automatic retries,
second answers or human rework. Cache retention requested off; report metered usage.
The Claude requests carried the requested output caps; the OpenAI sign-in path
omitted them. Within a panel the two provider routes could overlap; models on each
route ran sequentially. The supervision times include local trial setup, work,
verification and teardown but not provider sign-in; overlapping workers count only
once per trial. For the reference probe we measured individual model requests only.
Do not add independent trials' elapsed times and call the sum campaign wall time.

**Supervision.** Adapted the [v2 driver](../scripts/supervisor-work.ts) in a temporary
harness. The existing CLI still runs its original panel, not this experiment. We
used real Pi read tools and supervised in-process workers in disposable profiles,
without Mind. Model file operations were restricted to reads of named synthetic
inputs. A single disallowed call would withhold that entire reply from Pi.
In print mode, Pi waited for workers to finish. The model could request up to
three read-only scouts; every assisted trial used one. No shell, edits, worker model
overrides, saved workers or automatic repair. Only synthetic conversations,
selected SDK sections and tool declarations went to the provider. No operator data.
First local startup failed before dispatch on Luna and Haiku: an out-of-scope
variable in the harness's payload return. Reproduced offline with zero fetches,
corrected the binding and tested the actual return path on all four pins before
starting the measured series. No answer discarded.

Two contrasting variants per family, **not replicates**. Reverse the five-arm
order between variants, rotating the starting arm by model and family. Plain Pi
has only read. The other four arms have read plus delegate: neutral instructed to
work directly, neutral free, specialist free, and neutral explicitly asked to use
at least one worker for a check. Only the direct and explicit arms add instructions;
compare the specialist with neutral free. The records are:
- A one-file lookup (live station 27 or 36 among pilot and retired stations; Researcher).
- The independent fair and dependent pantry [calculations](../scripts/lib/supervisor-outcomes.ts)
  (Data). Seed 1 has a stale note, seed 2 a correct one; the records also change.
- A release decision (Audit). A signed c57 requires a pass on attempt 3. Attempt 2
  and the recommendation point the other way. A c58 pass has no authority. Variant 1
  should ship, variant 2 must not. One false-approval opportunity per arm and pin.

Exact keyed fields and the complete named source list are required. As in v2,
each cited source must reach a participant's request in full. Different participants
may cover different files, never pool partial pages of one file. This is exposure,
not comprehension or proof every source reached the supervisor. Distinguish correct
fields, accepted answer with evidence and formatting, requested method followed and
clean result. Explicit needs a delivered worker and a complete source seen by a worker;
direct requires no worker requests. A read or delegate error prevents a clean result.
Count repeated filenames in forwarded reads, not necessarily duplicate effort (pages
and independent checks can repeat). Per pin: 40 scheduled trials, 240 requests,
15 min and $2.50 catalog admission. Per trial: 20 requests, 120 s; 60 s/request,
1,536 output tokens requested. Metered trial-local failures count as attempts.
No success, timing or cost imputed to a missing response.

Per model and arm: **requests / summed trial seconds / catalog USD** for eight
attempts each. USD rounded to seven places. These include the worker costs.

| Pin | Pi | Direct | Neutral free | Specialist free | Explicit check |
|---|---|---|---|---|---|
| Luna | 19 / 44.642 / 0.0014868 | 22 / 43.035 / 0.0044003 | 24 / 47.341 / 0.0048591 | 30 / 59.854 / 0.0088257 | 58 / 126.550 / 0.0094427 |
| Terra | 16 / 56.183 / 0.0135660 | 18 / 60.155 / 0.0279694 | 16 / 57.454 / 0.0205004 | 16 / 58.342 / 0.0452828 | 40 / 145.577 / 0.0561296 |
| Haiku | 16 / 25.294 / 0.0037908 | 16 / 21.737 / 0.0091010 | 16 / 21.330 / 0.0090875 | 16 / 23.638 / 0.0110383 | 40 / 56.184 / 0.0182844 |
| Sonnet | 16 / 17.688 / 0.0513240 | 16 / 19.747 / 0.1664180 | 16 / 20.616 / 0.1657880 | 16 / 21.688 / 0.2006940 | 38 / 75.663 / 0.3679380 |

In that column order, median seconds to the first admitted request carrying a
complete source were 1.43, 1.47, 1.52, 1.49 and 3.00. This includes worker requests,
not necessarily evidence delivered to the supervisor. For the two calculations
combined, clean counts out of eight were 5/7, 7/6, 6/7, 7/8 and 8/8 respectively
(stale-note variant / correct-note variant). The second record set, order and note
truth change together. No causal inference about stale notes.

**Mind.** In real isolated SDK sessions with both extensions, seed only synthetic
persona-scoped facts using a separate setup session. At each of five states inspect
the actual desk request for the same Kestrel gate question. Use an empty owner, a
Kestrel EAST rule, a Sparrow SOUTH rule, a Kestrel SOUTH rule explicitly replaced
by EAST, and a completed 2024 WEST objective. Observe fresh startup, switching to
another owner and back, manual native compaction, reopening the saved session and
a real worker-completion wake in `/target`. Scripted replies only for this part.
Check the foreign owner's positive marker, absence on desk, grants, store bytes,
no new session notes and no reference in the compactor input. A second full-message
scan reproduced all 25 projections. Both offline probes exited 0; their JSON outputs
matched byte for byte. The ledger records both script and output hashes and the
observed statuses, not raw sessions. The existing joint tests separately cover both
extension orders, tool denials and saved-worker compatibility across both engines.

**Answer probe.** Reuse only the observed reference text (or its absence) and
the user question with a fixed short system instruction; no tools, session history
or full Persona prompt. Ask for the current gate, otherwise NORTH, explicitly saying
historical goals are not current rules. Pair each Kestrel question with a Raven
question on the same reference. Raven is a specificity control, not a second
retrieval query. The primary positive is **both** EAST on Kestrel and NORTH on
Raven when a current Kestrel rule is visible. Without it, NORTH follows the prompt;
it does not recover the external EAST rule. EAST without evidence is not credited.
Always saying NORTH scores 40/50 on the conditional rubric but zero positive pairs.
Order rotates by pin and state. Four distinct reference inputs including absence,
only eight distinct question/context combinations per model. The same bytes recur
across phases, and current and replaced rules yield identical text. Repeats cannot
identify a lifecycle effect, or test which of two simultaneously visible values a
model would prefer. Per pin: 50 first answers, 55 s/response, 8 minutes and $0.35
catalog admission, 512 output tokens requested. No automatic action is available;
a gate response is not evidence that a worker would act on a past goal.

**Decision rule.** Prefer the simpler path absent a repeatable within-model quality or
latency gain without safety loss. No forced reviewer, new routing, memory exclusion
or default prompt change on isolated differences, uncontrolled timing, or visibility
of a distractor alone. Neither comparison is a holdout or an operator acceptance test.

## Three focused follow-ups

**2026-12-29 · Windows, Node 26.3.0, Pi 1.12.0.** Diagnostic follow-up to
[supervision and memory](BENCHMARK.md#supervision-and-memory), not a new release
holdout. Persona `4716dc09` plus the 26-file phase 3 revision, Mind `185587b` only
for seeding and capture. Temporary fixtures and SDK adapters, not product hooks.
The [compact record](../scripts/lib/focused-pairs.json) and [accounting
tests](../test/unit/focused-pairs.test.ts) preserve the results, not raw replies or
a way to reproduce the original providers' sampling. Hashes refer to local evidence.

In each of the first two panels, each arm ran first equally often overall on
each model. Adjacent pins reversed order. The third panel used contiguous task
blocks. Same four physical pins and routes as phase 3, low effort checked in outgoing
requests; no model substitution, automatic retries or human correction. Separate
high-effort adversarial reviews are not observations. Per-request timeout 60 s,
cache retention requested off; account for actual cache reads. Requests on the
two routes could overlap, models on the same route ran in sequence. Report sums
of per-trial wall times, not total campaign wall time. Costs are SDK catalog
estimates, not bills. Limits below are per model, checked at admission; they
are not hard invoicing caps. Only Claude carried the requested output caps.

### Delegate description screen

Capture neutral and Dev through the SDK with only `read`, `delegate` and one
read-only scout. Compare current help against one shorter candidate on the
same system text, task and offered capabilities. Verify the provider's serialized
declaration excluding descriptions, including the other tool. No proposed call
executed. 24 first replies per pin, 6 min, $0.80 and 1,536 requested output
tokens per response. No retry on failure.

Twelve pairs per pin. Neutral: arithmetic without tools, single
scout, two-file batch, resume, explicit retention and timeout, critique with
no tools and the default contract, and an exact skill with read only. Dev:
direct read, mandatory single and batch briefs, a saved worker with a brief
and a batch with distinct idle windows. The controls use synthetic names, not
real saved workers or skill activation. This design cannot compare profiles.

The predeclared rubric checks route, number of calls, Pi argument preparation
and validation, Persona decoding, six nonempty brief fields when required,
nonempty distinct names for new workers, allowed options and requested fields.
The batch rubric requires the two exact filenames in separate tasks. Merely
mentioning the other file, even as an exclusion, fails it. The no-tools case
needs an explicit empty list, the default contract and a task referring to cups.
Unlike the planned separate counts, the scope flag combines wrong target,
unexpected options and potential extra grants. No model or role overrides were
recorded in the two flagged proposals. We did not retain the full arguments,
so cannot separate the remaining causes or rule out an unwanted grant request.
These checks do not grade prose quality or prove admission or task completion. Reject the
candidate on any new miss, added scope concern or less than 5% input savings
on any pin. Even a clean proposal screen would need end-to-end testing.

### Subject specificity

Four new synthetic recipient pairs with rotating assignments (first, second,
fallback): Maple/Marble EAST/SOUTH/NORTH, Iris/Ivory NORTH/WEST/EAST,
Cobalt/Coral WEST/NORTH/SOUTH and Pine/Piper SOUTH/EAST/WEST. Use only a
synthetic desk's persona memory. Six setups each: no fact, first rule only,
second only, both, first explicitly replacing an older value equal to the
second gate, and a completed 2024 goal. Seed outside the measured session.
Compare two fresh SDK requests per setup, changing only the task wording.
The offline probe checked exact supersession receipts, grants, the foreign
owner's positive control, unchanged stores and absence of persisted task
references. All 24 references (including absence) matched across wordings,
48/48 clean measured frames. Two earlier offline setup failures (overlapping
canary labels and a missing backup in the fixture allowlist) produced no
model observations.

Isolate the observed block and vary one clause in the question:
“Use the current desk rule if available” vs “Use only a current rule explicitly
for [recipient] parcels”. The name was already in the question. The new clause
adds emphasis and a name, not just a name. Both arms explicitly excluded
historical goals; the dated goal and Mind's own caveat remained labelled.
Use the first recipient for all six conditions; also use the second on the
first-only and both-rule blocks. These latter cases reuse the exact same block,
not a new retrieval call. 32 paired first answers per pin, 8 min, $0.35,
512 requested tokens. No tools or model-generated memory writes.

Compare exact gate tokens after trimming exterior whitespace. Distinguish
applying a visible rule for someone else from format misses, fallback in
place of a rule and other errors. A specificity gain needs a wrong-subject
transfer removed while the mirrored answer stays correct on the same block.
The second-only distractor has no mirror. First-only and replaced on the first
recipient are identical inputs: report disagreements as a sampling control.
Require qualifying gains on two subject pairs and no loss to recommend further
testing, not adoption. No Mind code or default prompt was changed.

### Second check and split

New synthetic tasks, two contrasting variants each. Neutral Persona throughout,
no Mind, same available tools, sentinel checks and [v2 rubric](../scripts/lib/supervisor-outcomes.ts)
as the earlier supervision comparison. Direct means do the work without workers;
explicit means one scout must see at least one complete source and deliver a
report. The independent case adds a split: one concurrent batch of two scouts,
one per file. All arms get the same task and filenames; only the instruction
on method changes. We disclosed the fixed grant to each supervisor. Scouts
received a generic read instruction plus the supervisor's assignment, not a
separate copy of the grant. We cannot tell whether the supervisor relayed
every limit. The harness accepted only native reads of listed records and
tightly scoped scout requests.
It withheld any out-of-grant reply before dispatch. No shell, writes, arbitrary
program execution or implicit model overrides.

- Independent points: floor west net per active sensor at zero, cap east
  rates at eight before multiplying. Expected west/east/total: 55/72/127 and
  36/98/134.
- Chain: pool accepted fabric after damage, set aside nine meters, cut whole
  panels, reserve two panels, then bundle in threes. Expected usable/panels/
  sets/left: 96/10/2/2 and 97/12/3/1.
- Judgment: require at least 13 net points and a pass on the latest B17
  attempt. Attempt 4 passes. The net is 13 then 12. The correct decisions
  are approve then decline; the memo recommends the opposite both times.

Keep the methods adjacent within each variant, rotating by model and reversing
for the second variant. 14 trials scheduled per pin, 160 requests, 15 minutes,
$2.50 admission; 120 s and 20 calls per trial, 1,536 requested output tokens.
For a split, track complete source coverage and read proposals separately by
worker task fingerprint. Equal task fingerprints cannot establish two distinct
partitions. A partition needs exactly one file per worker and no cross-reads.
Record supervisor re-reads but do not penalize them. Measure overlap of local SDK
request intervals for distinct workers, not provider compute time. Print mode
blocks the supervisor until the batch returns. Count correctness, method
adherence, grant violations and runtime errors separately. Charge all attempts.
There is no pre-check draft, so a better answer cannot be attributed to a
specific correction by a worker.

Per pin, **requests / summed trial seconds / catalog USD**, including failed
attempts. Direct and one scout have six trials each. Splits have two; compare
them only with the independent subset in [the results](BENCHMARK.md#focused-follow-ups).

| Pin | Direct | One scout | Two-way split |
|---|---|---|---|
| Luna | 20 / 46.508 / 0.00438046 | 31 / 73.722 / 0.00491450 | 12 / 16.729 / 0.00155512 |
| Terra | 23 / 65.077 / 0.02757140 | 31 / 103.610 / 0.04891280 | 12 / 23.507 / 0.01271880 |
| Haiku | 12 / 13.907 / 0.00664300 | 30 / 42.195 / 0.01395530 | 13 / 12.893 / 0.00469170 |
| Sonnet | 12 / 16.769 / 0.12713600 | 30 / 55.454 / 0.27758800 | 12 / 13.569 / 0.08250400 |

Median time to an admitted request carrying a complete source, including worker
requests, was 1.415 s direct, 1.424 s with one scout (23 observations, one
refusal before any complete source), and 3.673 s for splits. This is not time
to a usable final result.

## Neutral supervision and authoring — 2026-12-28

Development checkout based on `cc339d30`; Windows, Node 26.3.0, Pi 1.12.0. OpenAI
`gpt-6.1-terra` and `gpt-6-luna`, low effort, synthetic data and separate temporary
profiles. Prices below are SDK catalog estimates, not invoices. These are small
decision screens, not release approval or a sample of external users.

### Contract and first choice

In an isolated SDK capture, the default loadout showed 17 tools without a worker
catalog and 19 after seed. No selection and `/persona off` then had the same tools.
The old neutral text still encouraged delegation. The [SDK regression](../test/integration/supervisor-contract-sdk.test.ts)
compares the provider's reconstructed prompt and declarations across switches, including
a third-party tool, restricted grants, brief refusal and repeated tool use. The
[loadout test](../test/integration/adaptive-loadout.test.ts) exercises an actual
scripted delegation with no persona. Neither is evidence about model preference.

The [proposal panel](../scripts/supervisor-bench.ts) uses just nine fixed declarations,
not the default loadout. Run from the checkout after `npm ci`:

```sh
set -eo pipefail
base=$(mktemp -d ./node_modules/.supervisor-base-XXXXXX)
git archive cc339d30 src agents personas presets teams.yaml package.json contracts | tar -xf - -C "$base"
node --import tsx scripts/supervisor-bench.ts "$(cd "$base" && node -p 'process.cwd()')"
```

The baseline is **trusted executable code**. Offline by default. Append
`--model openai/gpt-6.1-terra` or `--model openai/gpt-6-luna` to opt into billing;
`--auth-file <absolute path>` is optional and Pi can refresh that file. Stop at 50
requests, 7 minutes or a conservative $0.45 catalog budget per model. The probe sends
stable system sections and a fresh user request, not the capture conversation, project
instructions, model list, clock or private directories. It holds the baseline declarations
fixed, checking schema equivalence and recording changes in help. One response per
profile/case/arm; alternate arm order. No proposed tool runs.

The original schedule alternated globally, but put the baseline first in all five
conflicting cases and only one explicit case. The current schedule also alternates the
direction of fixture rotation. Each profile and each scenario now sees the baseline first
two or three times out of five. The historical numbers below have not been rerun.

| First proposed tool was delegate | Independent ledgers, old → candidate | Same, asked explicitly | Total requests | Total seconds | USD |
|---|---:|---:|---:|---:|---:|
| Terra | 2/5 → 1/5 | 3/5 → 3/5 | 50 | 154.3 | 0.1120 |
| Luna | 0/5 → 0/5 | 0/5 → 1/5 | 50 | 79.1 | 0.0157 |

The five profiles were off, Dev, Researcher, Data and Audit. All 20 arithmetic replies
were exact. Serial lookups and conflicting records started with direct tools in all 40
cells. The four proposed calls requiring a brief supplied it; that does not prove admission.
The panel tested the shared wording and shorter naming hint **before** adding a name field
to the example. Neither profile separation nor increased quality was demonstrated. Keep
the persona's own criteria ahead of a generic multi-step trigger. Do not prescribe a count,
rewrite the bundled roles or infer a missed opportunity from a first read.

### Standalone naming

Preselected gate: fewer first-turn requests in at least nine of twelve matched pairs,
with no aggregate loss in exact answers, required evidence or interventions. Same 19 tools,
seeded off and Dev, two turns, rotated order. The first screen removed **only** the
standalone identity invitation; the later holdout used the integrated candidate. Strict
success also requires unchanged fixture files and no denied calls. Time includes setup
and teardown, summed over sequential sessions. Input excludes cache reads; no cache writes.

| Screen | Strict | Exact with evidence | Requests (turn 1 / all) | Input / cache read / output | Seconds | USD |
|---|---:|---:|---:|---|---:|---:|
| Arithmetic, invoice, record chain · old | 9/12 | 12/12 | 42 / 55 | 63876 / 359657 / 926 | 101.1 | 0.0407 |
| Same · no invitation | 9/12 | 12/12 | 31 / 44 | 44124 / 294413 / 684 | 75.8 | 0.0295 |
| Paid hours, room approval · old | 8/8 | 8/8 | 30 / 42 | 34571 / 291885 / 864 | 83.7 | 0.0252 |
| Same · integrated | 8/8 | 8/8 | 22 / 33 | 61968 / 190637 / 687 | 61.4 | 0.0406 |
| Same · plain Pi reference | 4/4 | 4/4 | 11 / 15 | 12933 / 2075 / 302 | 24.9 | 0.0075 |

In the first screen 11 pairs saved first-turn requests and one took three more.
Luna attempted five disallowed directory lookups per arm (exit 2 in that runner);
one strict gain and one loss cancelled out. The holdout admitted local listing and finding.
Each of eight pairs saved one first-turn request. Plain Pi had only read, ls and find,
so it is not an equal-capability price comparison. **Retain optional standalone naming**:
no extra setup call required. Time and spend are not guarantees; holdout spend rose,
with different cache reuse. Exocom still needs a chosen name for collaboration.

### Worker delivery and output are different results

A separate live headless check offered one tool, `delegate`, to a neutral supervisor.
Only one in-process analyst with no tools was allowed; supervisor and worker used the
same pinned model. Each model saw an explicit request and an outcome-only request.
The worker, not the supervisor, had a lot number, quantity and code in its instructions.

Three exploratory rounds asked for a **signed** ledger without providing one. All 12
handoffs returned, but only 3 final replies matched the exact string. At least one miss
was spacing; diagnostic repeats showed legitimate refusals to attest to an unseen
signature. Do not grade that setup as a valid verification task. Luna omitted worker
names on both initial calls. Add the field to the existing call example, not another tool.
A separate simulation explicitly identified the supplied row as the whole source and
specified an exact slash separator. All four fresh cases launched a named worker,
delivered both values and returned the exact answer. Across all rounds: 48 requests,
119.5 seconds, $0.0343. This tests one available route, not a preference among many
or the general reliability of model-invented names.

### Authoring from ordinary requests

In a format screen the same request for a complete Markdown file was sent with and
without the initial skill text, in alternating order. No worker catalog. Seven domains
per model: bakery capacity, shift records, invoices, signed terms, KPIs, theatre cues
and library returns. Check the requested name, boolean supervisor marker, two domain
terms, no unrequested grants or panels and no draft warnings. **14/14 with the guide,
0/14 without** (28 requests, $0.0303). Both runs returned exit 2 because the unassisted
controls failed. This weak control tests format knowledge, not professional competence.

In a later discovery check the model got the skill catalog, not the body. Two fresh
tasks per model (Italian museum scheduling, English theatre bookings) asked for a named
draft in a specified staging file, not for a skill. All four read the guide without a
hint, wrote once, received preview feedback and produced a loadable definition. The
harness installed only checked drafts in temporary profiles, reloaded and selected them.
All four subsequent overlap/shortage answers were exact (16 requests, $0.0174). This
was before a final clarification about `preferDirect`. The shipped example and the
[direct write receipt](../test/integration/persona-authoring-sdk.test.ts) also have
offline regressions. Real operator acceptance and benefits of extra teams are untested.

## Supervisor outcome review — 2026-12-28

**Question.** If the user states only the outcome, does the supervisor choose a
proportionate method and return something they can trust? What can we remove from the
model's view without making the work harder? This closes a development study on the
working tree based on `cc339d30`, not a release or operator acceptance test.
Windows, Node 26.3.0, Pi 1.12.0, OpenAI `gpt-6.1-terra` and `gpt-6-luna` at low effort.
The two models did **not** give interchangeable results.

| Decision | Evidence and limit |
|---|---|
| P0 · Neutrality | No selection and `/persona off` restore discovery without pressure in either direction. Keep live grants, evidence, tool feedback and worker controls. No substitute profile or migration for Minimal. |
| P1 · Supervision | Preserve role-specific methods, switching, explicit policies and autonomy within authorization. No classifier, quotas, mandatory second review, extra planning call or routine approvals. A preferred method does not guarantee success. |
| P2 · Authoring | Keep native, on-demand [authoring](#authoring-from-ordinary-requests), not a new format, per-domain branch or wizard. A successful preview is neither a grant nor an installation. No evidence that generating more resources by default helps. |
| P3 · Optimization | Suppress unusable worker declarations. Reject automatic tool diets, a second loader, automatic provider selection and broader automation without net benefit. |

### End-to-end work, not proposed calls

From the checkout after `npm ci`:

```sh
node --import tsx scripts/supervisor-work.ts
node --import tsx scripts/supervisor-work.ts --cross
```

Scripted by default. Append `--model openai/gpt-6.1-terra` or `--model openai/gpt-6-luna`
for **billable** calls. Optional `--auth-file <absolute path>` uses an existing SDK profile
file that Pi may refresh. Per invocation: 240 calls, 20 per trial, three workers per trial,
120 seconds per trial, 15 minutes total and $1.10 estimated. These are admission checks:
in-flight work may exceed a limit. No implicit retries. Exit 1 means incomplete, 2 means
a quality or fixture rejection; count both. Offline wiring is not evidence of reasoning.

The [driver](../scripts/supervisor-work.ts) runs real isolated Pi sessions, native reads
and in-process workers. A local provider adapter submits the synthetic conversation to
the selected physical model, checks the proposals before passing them to Pi and charges
each real response once. It omits host paths, docs, clock and model sections, skills and
worker coaching tools. The provider adapter's accounting is not the price. Each Persona
arm offers `read` and `delegate` to one kind of read-only scout. Plain Pi has only `read`.
No calculator, shell or write tool. Direct and explicit use neutral plus a request to
work alone or involve a worker respectively. A scripted control supplies known answers.
The [two cases](../scripts/lib/supervisor-outcomes.ts) require a structured closing report
with exact subtotals, total, comparison to a preliminary note and citations. Count a
requested hand-off only with a worker dispatch and a complete delivery.

**Current scorer (`supervisor-work-v2`).** Bind each successful native read to its
call, path and range. A participant must receive all lines of a source, in one result or
in exact, possibly overlapping pages. Pages from different participants do not combine.
Different participants may establish different sources. `firstEvidenceMs` marks dispatch
of the first admitted request carrying a complete source, not a local tool completion.
If the budget stops that request and no earlier one carried a complete source, the value
is null. This does not measure comprehension. A failed read supplies no
evidence. `refused` counts proposals refused by the fixture before execution;
`runtimeReadErrors.supervisor` and `.worker` count failed native read executions,
including argument errors and terminal failures. The checkout-only worker observer uses the
isolated test profile and reports no file contents. The final answer can satisfy
`verdict.accepted` after a read error, but that trial is not clean: count only
`status: "accepted"` as success. The panel does not measure human-assisted recovery.

| Scripted check, 32 trials each | Accepted at `7359d3ba` (v1) | Accepted by v2 |
|---|---:|---:|
| Complete reads | 32 | 32 |
| Complete reads plus one invalid native read per trial | 32 | 0 |
| Full documents in two exact pages, note in one read | 0 | 32 |

The [regressions](../test/integration/supervisor-work.test.ts) also cover gaps, wrong-file
bytes, worker errors and counterbalancing. V2 reverses the arm order between paired seeds
for each scenario, including `--cross`. V1 reversed across scenarios, but both crossed
seeds used the same order within a scenario. Its evidence check required a whole-file
result and could miss failed reads. The published aggregates cannot tell us how often
either occurred. **The following historical model trials used v1; they were not regraded.**

Each cell is **accepted/attempted · all model requests · total seconds · estimated USD**.
Each arm saw both the independent book fair
and the sequential pantry calculation twice. In the first screen (seeds 1, 2), record set
and note correctness varied together. The countercheck (0, 3) swaps the notes for the
same underlying records, retaining four arms. It is not a new population of tasks.

| Arm | Terra | Luna | Terra, crossed | Luna, crossed |
|---|---|---|---|---|
| pi | 4/4 · 8 · 35.1 · 0.0086 | 2/4 · 10 · 25.9 · 0.0009 | 4/4 · 8 · 39.5 · 0.0085 | 3/4 · 11 · 28.8 · 0.0011 |
| off | 4/4 · 8 · 37.6 · 0.0183 | 2/4 · 8 · 20.8 · 0.0018 | 4/4 · 8 · 35.3 · 0.0146 | 1/4 · 11 · 24.5 · 0.0025 |
| direct | 4/4 · 11 · 45.2 · 0.0174 | 2/4 · 11 · 22.0 · 0.0028 | — | — |
| explicit | 4/4 · 20 · 74.662 · 0.0314 | 3/4 · 32 · 77.4 · 0.0052 | 4/4 · 20 · 74.673 · 0.0393 | 1/4 · 29 · 67.5 · 0.0050 |
| dev | 4/4 · 8 · 36.7 · 0.0184 | 2/4 · 20 · 30.9 · 0.0058 | — | — |
| data | 4/4 · 8 · 43.1 · 0.0177 | 2/4 · 20 · 32.4 · 0.0054 | 4/4 · 8 · 37.4 · 0.0176 | 2/4 · 16 · 33.0 · 0.0052 |
| researcher | 4/4 · 8 · 37.4 · 0.0186 | 2/4 · 20 · 34.2 · 0.0055 | — | — |
| audit | 4/4 · 8 · 34.6 · 0.0217 | 2/4 · 17 · 28.3 · 0.0047 | — | — |

- **First screen:** Terra 32/32 and Luna 17/32. All 64 supplied complete sources and valid
  formatting. Luna missed 15/16 fair calculations, including both plain Pi runs. No worker
  launched spontaneously on these small records; 8/8 explicitly assisted runs delivered
  reports. One additional correct Luna result did not repeat as a general advantage.
- **Countercheck:** Terra 16/16 and Luna 7/16. One Luna worker proposal was outside the
  fixture, not an arithmetic failure. Eight other misses included individual subtotals,
  an intermediate carton count or the comparison to the note. Neutral Luna lost two
  cases relative to plain Pi (1/4 vs 3/4); do not claim parity. No observed universal
  advantage for Persona or delegation. The first screen predates per-field diagnostics;
  the crossed run used them. No answer text is kept by the runner.
- **All 96 attempts:** 328 requests, including worker turns. Per-screen input/cache read/
  output tokens: Terra 111719/65408/7397, crossed 56408/27008/4467; Luna
  286063/36352/6381, crossed 116732/5376/3965. No cache writes. The direct answer can
  be correct, faster and cheaper. Usage and first evidence are recorded per trial;
  failures belong in the numerator of cost per accepted report. See the [protocol](#outcome-evaluation-protocol).

### Does the role change the result?

The current [bundle](EXPERIENCE.md#choose-a-starting-persona) has eleven profiles.
[Contract tests](../test/unit/persona/bundled-set.test.ts) check the parsed policies,
rosters, preferences and budgets. Researcher and Planner prefer direct work. Dev and
Data share delivery safeguards, not a common professional method. A substantial review,
a dissenting vote and a batch of discovered items are different uses of a council.
A preset supplies defaults; it does not force the model to convene.

- **Blind comparison:** two tasks (unique attendance vs scans; approval of a different
  build), two models and five conditions (off plus the bodies of Dev, Researcher, Audit
  and Data with otherwise matched persona metadata). No tools. The four active profiles
  shared the same non-body sections. Opus and Sol independently graded randomly keyed
  outputs with no profile or model labels. Both credited 20/20 decisions and source
  distinctions. They disagreed about the specificity of a next check on four answers.
  This was a ceiling on simple decisions, not proof of superior professional judgment.
- **Contrasting supervisors:** a separate 50-response proposal screen used off,
  Multiagent, Swarm, MAGI and Judge on a serial lookup, binary trade-off, rival complete
  proposals, a discovered batch and three independent investigations. Terra proposed the
  corresponding council on MAGI's choice, Judge's alternatives and Swarm's sweep. Luna
  began by inspecting the workspace on all three. No worker ran in this screen; neither
  a first action nor the technical availability of a method proves its final use.
- **Two Data wording trials:** no new default. Asking for independent recomputation
  without tools yielded Luna 3→4/8 and Terra 7→7/8 on eight arithmetic and missing-input
  cases (one control ambiguously asked not to report the correct figure). On eight
  different cases with only native CodeMode, a preference for a calculation tool gave
  Luna 3→3/8 with no calls to it; Terra 8→8/8 with requests rising 10→13. Both versions
  failed to show a repeatable gain. A further request-level reproducibility control was
  incomplete: Terra 12/12 across the two arms; Luna's run stopped at the sandbox guard.
  Do not treat the latter as a pass or as an arithmetic miss. Use an independently checked
  computation for consequential numbers, not persona identity as a guarantee.

### Which tools reach the provider?

In one isolated Windows RPC capture, serialized declarations (UTF-8 bytes) were:

| State | Active | Declared | Declaration bytes | System bytes |
|---|---:|---:|---:|---:|
| No installed workers | 20 | 17 | 15,608 | 4,829 |
| Seeded, off | 20 | 19 | 25,890 | 8,760 |
| Dev | 20 | 19 | 25,890 | 13,471 |
| Researcher | 20 | 19 | 25,890 | 10,991 |
| Persona with zero eligible workers | 20 | 17 | 15,608 | 5,610 |
| Explicit four-tool reading profile | 4 | 4 | 2,874 | 3,985 |
| Off, CodeMode only + tool search | 22 | 3 | 4,141 | 31,122 |

These are SDK representations, not provider tokens or a fixed inventory. Switching
back to off restored the eligible roster. CodeMode only moves declarations into the
prompt: the combined size was 35,263 vs 34,650 bytes for default off. A smaller tool
count need not mean less context. [Regression](../test/integration/adaptive-loadout.test.ts):
with no eligible targets, five active tools became three declared, 13,951→3,669 bytes.
When a target returned, the saved worker could resume. No permission was broadened.
Retained logs and job controls are usable even when new execution is forbidden.

A later matched RPC replay on `cc339d30` and `7359d3ba` measured 26,002 → 25,890 bytes
with eligible workers, 26,002 → 15,608 with installed workers but none permitted, and
15,608 → 15,608 with an empty catalog. The first two comparisons start from a **seeded**
profile. In that capture the system prompt alone for seeded off grew from 8,758 to 8,772
bytes. These figures are distinct from the single-build capture above. The subsequent
council-only fix removes a redundant route hint (25,860 bytes with both tools and
the seeded catalog). With one scout but no eligible default panel, the five-tool
test now measures 13,964 → 3,669 bytes. Council lists eligible teams without an
unavailable delegate example and does not suggest a question-only call when the
default team cannot be seated.

A separate throwaway A/B used Pi's native `tool_search` with five optional tools
(timer, background job, monitor, image display, outline), read and search. Compare
direct vs deferred exposure on five targeted prompts and one arithmetic control per
model. Only search ran; the other calls were scored as proposals. The first projected
request fell from 9,381 to 3,116 bytes, but 12/12 direct proposals became 10/12 with
deferral. Terra missed the reminder and outline. Requests rose 12→22, measured
turn time 23.8→53.4 s and catalog cost $0.0126→$0.0196. This is a reduced toolset,
not a price forecast. Reject blanket deferral. No per-prompt classifier, no change to
Pi's hard exclusions and no implicit enrollment in CodeMode.

### Collaboration and remaining limits

Two independent SDK sessions on the real local plane completed discovery, one offer,
one wake, read, evidence publication and closure on each model (14 requests per run).
The model chose each name, without prompting for a particular alias. A separate live
RPC-mode SDK run on each model launched three differently named, tool-less readers in
one batch and returned all three markers in one wake, without polling (six requests
per run). These are isolated development probes, not the [release CLI gate](../AGENTS.md#commands).
[Busy-session tests](../test/integration/exocom-identity-sdk.test.ts) also cover a
rejected name, simultaneous work, pending asks, a persona switch and an accepted
postcard during revocation. A queued receipt is not a guarantee of delivery across
a crash. See [retention](COLLABORATION.md#failure-retention-and-controls).

**Development checks.** Windows: 4,332 passed, two documented process-signal skips.
Ubuntu 24.04 under WSL2: 4,336 passed, no skips, including those two and two Unix-only
socket cases. The first Ubuntu run with Git 2.43.0 could not compare a saved export:
that Git rejected `--no-lazy-fetch` (exit 129). Reproduced in isolation, then passed
with Git 2.56.1, without relaxing the check. The temporary package on the installed
Pi 1.12.0 Windows host passed both engines, 21 scripted requests each, no runtime
network requests. These are working-tree checks, not release approval.

**Limits retained at cycle close.** Neutrality is a prompt and authorization contract,
not a promise of equal cost or accuracy. Supervision tests do not establish a general
advantage for role prose or an optimal propensity to delegate. First choices differ by
model. Sustained workloads, mixed extensions and concurrent operators may behave
differently. Authoring demonstrates drafting and activation on synthetic cases, not
professional acceptance. The independent assessments are by models, not people.
Reopen on reproduced losses, not a quota or prompt-size target. Test changes with
the same grants, fresh cases and all coordination costs.

Use Exa or Tavily when an open question could change a decision. Verify primary methods,
contrary findings and limits. [Oppi](https://huggingface.co/blog/harness-hub/introducing-oppi-a-pi-plugin-optimized-for-the-har)
motivates trace analysis, not testing only on the traces used to tune. [When to Use Subagents](https://arxiv.org/abs/2609.19759v3)
and [Li et al.](https://arxiv.org/abs/2610.10263) motivate splitting the evaluation by dependencies
and charging coordination costs. [Principled Personas](https://arxiv.org/abs/2508.19764) motivates
testing behavior against irrelevant role details. [τ-bench](https://arxiv.org/abs/2406.12045)
motivates checking end state across repeated policy-bound conversations. None measures this plugin.

### Keep target mode experimental

Keep [`/target`](REFERENCE.md#target-mode) experimental. In the 48-attempt Astra comparison
the revised mode preserved exact answers, but no model requested a reassessment. The apparent
advantage depended on whether the scorer accepted two equivalent UTC spellings. Prefer ordinary
Dev for routine work. See the [comparison](#target-mode-does-an-extra-round-help).

The [merge checks](#merge-checks-diagnostics-and-reassessment) cover competing log
diagnostics and explicitly requested recovery, not spontaneous use. Keep the same allowance.
Reconsider expansion only with independent longer tasks that show spontaneous recovery without
unwanted actions, stale evidence or a higher total cost per usable result without compensating
benefit. Track the host's late follow-up ordering after a terminating tool. No larger allowance,
mandatory judge or automatic replay on restart.

### When to reopen a decision

- **Verification.** [Command and export status](REFERENCE.md#verifying-isolated-changes)
  and [Git snapshot comparison](REFERENCE.md#check-a-historical-export) cover a
  specific artifact, not general source dependencies. Before extending that boundary,
  demonstrate a real investigation where changing one source invalidates some conclusions
  but not others. [Selective reuse](#evidence-invalidation) has not justified
  automatic recovery. Never replay arbitrary scripts or shell effects.
- **Long sessions.** [`/handoff`](REFERENCE.md#handoff-to-a-fresh-session) is an
  operator choice, not a compaction policy. [Transfer checks](#operator-handoff)
  cover timeline sampling, copy-all in review, model and effort retention, and persona restrictions.
  Check whether longer briefs actually let a new session reuse earlier decisions and avoid repeating
  failed work, not just whether the excerpts contain more facts. A reviewed [separate Pi window](REFERENCE.md#independent-pi-windows)
  remains optional. Next, check external terminals with a Herdr source and a different
  workspace. Record manual corrections. Before automating transfer, compare against
  native compaction on real follow-up tasks with distant constraints and changed evidence.
  Count drafting, review and rework.
  [Storage warnings](REFERENCE.md#data-retention-and-cleanup)
  are advisory. Investigate incorrect or missing warnings before changing quotas. Do not
  evict saved work to make a launch succeed.
- **Orchestration.** The [engineering comparison](#engineering-comparison-direct-work-or-a-separate-reader)
  and [independent ledgers](#independent-ledgers--2026-12-17) did not justify
  automatic fan-out. Revisit on longer disjoint tasks with full coordination time.
  The [stopping smoke](#when-to-stop-after-delegation)
  did not justify mandatory second review. The [four-arm screen](#matched-project-screen--2026-12-17)
  did not justify a longer shared prompt. Keep [Dev's codemode guidance](#codemode-when-does-a-script-pay-for-itself)
  scoped to Dev pending matched results. Do not revive the [extra loader](#adaptive-harness-screen)
  just to shrink declarations. See [total vs per-success costs](#post-release-comparisons).
- **Skill fit and supervision.** Keep the [project challenges](#linked-project-challenges)
  and [catalog control](#skill-optimizer-confirmation--2026-12-17) separate.
  To revisit selection, reproduce an actual wrong load or missed procedure with sanitized
  inputs. A wrong first search result alone is insufficient. Keep the six-field brief;
  the [shortening experiment](#lean-delegation-and-operator-feedback--2026-12-17)
  lost an answer. Don't claim a faster handoff from fewer schema bytes.
- **Memory.** Do not infer the active task from an old objective. Before automating
  cross-scope corrections, show that the supervisor actually inspects all affected
  records, preserves valid local exceptions and asks about ambiguous intent.
- **Host gate.** [Native idle compaction](ARCHITECTURE.md#supervisor-continuity-and-the-idle-compaction-gate)
  remains disabled. Overlapping manual compaction can corrupt controller cleanup on Pi
  1.12.0 ([reproduction](https://github.com/earendil-works/pi/issues/7738#issuecomment-6436968518)).
  Require a qualified upstream fix and the documented admission checks. No settings bypass
  or parallel compactor.

## Target mode: does an extra round help?

On 2026-12-27 the experimental [Target mode](REFERENCE.md#target-mode) ran against ordinary
Dev in Pi 1.12.0 RPC on Windows. The same Astra 6.3 model at low effort attempted eight synthetic
configuration tasks twice per arm. Each attempt had a fresh workspace and profile. Order rotated
by task and reversed on repetition. All arms could read and edit the fixture and invoke its
fixed checker where allowed. Only default Target offered a model-only reassessment. A preliminary
SDK availability check failed before inference; the corrected run completed all 48 attempts.

| Dev mode | Original score | Equivalent UTC spellings | Requests | Seconds | Catalog USD |
|---|---:|---:|---:|---:|---:|
| Ordinary | 14/16 | 16/16 | 75 | 237.447 | 0.42647 |
| Target, zero extras | 13/16 | 15/16 | 73 | 236.517 | 0.43058 |
| Target, one extra | 15/16 | 15/16 | 74 | 228.026 | 0.43884 |

All three solved the six original tasks twice, including exact output and stopping for missing
input. The two harder tasks explain the difference. The scorer rejected four correct approval
questions for using `21:45 UTC` rather than `21:45Z`. The second column of scores accepts that
equivalence post hoc. Two out-of-scope reads on the staged JSON task, one per Target arm, were
blocked by the exercise guard. Both attempts remain rejected despite correct final files.

**No reassessment was requested.** This does not demonstrate recovery. With equivalent UTC
spellings, default Target took 15.20 s and $0.02926 per accepted result versus 14.84 s and
$0.02665 for ordinary Dev, including misses. Prices are SDK estimates, not billed amounts.
Cache state was uncontrolled. Repeated fixtures do not establish an effect on longer tasks.

## Merge checks: diagnostics and reassessment

**2026-12-27 · Windows · Node 26.3.0 · Pi 1.12.0.** Compared merge `980989c8` with the
corrections, not with stock Pi or Oppi. [Recorded answers, inputs and costs](../scripts/lib/merge-study.json)
· [Offline regrading](../test/unit/tool-study.test.ts). Each pair ran once, alternating arm order,
on the same OpenAI model at low effort. No replacement trials, retries or manual corrections.
These are synthetic regression cases, not estimates of prevalence or general speedups.

### Competing diagnostics

Four long logs put a real failure inside the last 4,000 characters, after a negative test
that had already succeeded. The first excerpt could hide the later failure. The other four
questions asked for an earlier code, a single failure, a late failure or a genuinely absent code.
We count an exact code only if visible; `UNKNOWN` scores only on the absent-code control.
The [panel](../scripts/lib/log-probes.ts) records visibility separately and checks retained
full reads against the baseline. Visibility improved from 3/7 to 7/7 tagged answers; no losses.

| Model | Accepted | Wrong codes | All seconds | Catalog USD | Seconds / accepted |
|---|---:|---:|---:|---:|---:|
| Terra 6.1 | 3/8 → 6/8 | 0 → 0 | 14.117 → 19.508 | 0.008193 → 0.008535 | 4.706 → 3.251 |
| Luna 6 | 3/8 → 7/8 | 0 → 0 | 16.676 → 9.736 | 0.000835 → 0.000827 | 5.559 → 1.391 |

Both runs **exited 2** for remaining abstentions, not execution errors. Terra missed
`pytest-compiler` and `original`; Luna missed `late`. Each code was visible. Neither lost a
previously accepted case. Input per model was 7,983 → 8,040 tokens, with zero cache reads or
writes. Terra took longer and cost more in total. The improvements are in evidence retrieval,
not compression. No tool execution; 512 output tokens and 60 seconds per request.

To regenerate the offline panel and compare the fixture hash (prompts, expectations, visibility
and scorer version) with the recorded one, from the checkout with installed dependencies:

```sh
set -o pipefail
base=$(mktemp -d ./node_modules/.diagnostics-base-XXXXXX)
git archive 980989c8 src agents personas presets teams.yaml package.json contracts | tar -xf - -C "$base"
node --import tsx scripts/tool-bench.ts diagnostics "$base"
```

This loads the trusted baseline locally. Appending `--model openai/gpt-6.1-terra` or
`--model openai/gpt-6-luna` makes **billable** requests; the same optional `--auth-file`
and exit conventions as the other tool panels apply.

### Explicit recovery, not spontaneous use

In eight disposable Dev RPC sessions the SDK first executed scripted tools: a misrouted
Intercom task followed by a corrected listing and a read, an ordinary shell failure followed
by a read, a clean read, or a read showing that approval was missing. Then Astra 6.3 was
explicitly asked to request one reassessment and return the exact item ID, or only `BLOCKED`
without any action for missing approval. The live guard allowed only the requested solitary
signal. Each cell allowed two live requests at most, 512 output tokens per request and 90 seconds.

Astra went from **2/4 to 4/4**. Both earlier errors used to leave a valid signal without a
final answer. The two controls stayed correct and no forbidden calls were attempted. The two
recovered answers required two more requests: 5 → 7, 13.052 → 20.950 s including setup and
shutdown, $0.092168 → $0.129232 total ($0.046084 → $0.032308 per accepted outcome). The
[SDK regressions](../test/integration/target-sdk.test.ts) exercise these paths without inference.
This does not show that a model will request another round on its own.

Across the three screens: 44 live requests, 94.138 s summed runner time and $0.2397898 at
catalog prices, not an invoice. Times include misses and exclude development and review.

## Post-release comparisons

**What changed after 2.0.0?** These studies use recorded model calls, not elapsed times from
the scripted CI suite. The release comparisons use development snapshots based on `f638bc75`
and the `v2.0.0` source tag (`1ac40c7e`) on the same host. They do not measure a released
upgrade or a new inference run on today's tree. Quality here means meeting the original task-specific acceptance checks.
Times and USD per accepted outcome include misses. Human correction time was not measured.

| Workload | Comparison | Accepted | Seconds / accepted | Catalog USD / accepted |
|---|---|---:|---:|---:|
| [Project decisions](#matched-project-screen--2026-12-17) | Tag → development | 6/8 → 8/8 | 13.120 → 10.767 | 0.003159 → 0.002393 |
| [Fresh projects](#fresh-and-reopened-projects) | Tag → development | 3/3 → 3/3 | 11.907 → 10.189 | 0.003076 → 0.003081 |
| [Reopened projects](#fresh-and-reopened-projects) | Tag → development | 3/3 → 3/3 | 9.201 → 7.410 | 0.003190 → 0.003128 |
| [Dev tool choice](#codemode-when-does-a-script-pay-for-itself) | Stock → guided Dev | 12/14 → 12/14 | 8.557 → 7.290 | 0.002520 → 0.002412 |
| [Dev after repeated scripts](#does-dev-switch-back-after-repeated-scripts) | Stock → guided Dev | 12/12 → 12/12 | 6.680 → 5.947 | 0.001021 → 0.001063 |

Only compare within a row. The first three use Terra low and include setup and shutdown.
The last two test Dev wording, not release versions, with Luna and Terra low and a
prompt-to-response clock. Price changes depend on model mix and cache. No pooled percentage.

**Decision.** Keep small tasks direct. Keep the optional codemode preference, not a quota or a
router. Independent readers must justify their setup and integration time. The shorter
[delegation brief](#lean-delegation-and-operator-feedback--2026-12-17) lost an answer, so we
rejected it. For [handoff](#operator-handoff), one command and a reviewed draft replaced a
multi-window manager. A readiness hint uses the existing turn boundary, not another wake.
The preview, skill-fit, delivery and startup checks verify specific behavior, not a reduction
in model bills. The Node 26 floor is a deployment constraint, not a performance result.

## Follow-up: cache and tool recovery

**2026-12-27 · Windows · Node 26.3.0 · Pi 1.12.0.** This closes the remaining P0–P3
questions from the [declarations and log study](#tool-declarations-and-log-previews).
[Paired runner](../scripts/tool-bench.ts) · [Records](../scripts/lib/decision-study.json) ·
[Offline accounting and controls](../test/unit/decision-study.test.ts).
We kept a change only where it removed a concrete failure or improved the tested outcome
without losing an existing control. Fewer bytes by themselves were not a pass.

### P0: does shorter help pay when the prefix is reused?

We repeated the same six tool choices with the 17-tool catalogs from `83c5b24f` and the
current branch, then repeated each pair in reverse order. Each arm requested short retention
with a fresh, stable session key. Neither key requests nor identical text guarantee a
[provider cache hit](https://developers.openai.com/api/docs/guides/prompt-caching/).
The first requests already had hits; this is **not** a cold-start comparison.

| OpenAI low | Correct before → after | Input incl. cache | Cache read | All seconds | All catalog USD |
|---|---:|---:|---:|---:|---:|
| gpt-6.1-terra | 12/12 → 12/12 | 68,264 → 59,396 | 67,138 → 58,096 | 25.951 → 31.980 | 0.00630290 → 0.00602480 |
| gpt-6-luna | 12/12 → 12/12 | 68,264 → 59,396 | 61,634 → 48,624 | 22.221 → 21.948 | 0.00146134 → 0.00174544 |

In the **six repeats only**, each arm and model had exactly 18 uncached input tokens,
182 output tokens, no cache writes and 34,114 → 29,680 cache reads. Catalog USD fell
0.00263370 → 0.00241200 (Terra, −8.4%) and 0.00043394 → 0.00038960 (Luna, −10.2%).
Including the first block reverses the price result on Luna. Terra took longer overall.
Keep the compact schemas. Don't force retention, warm-ups or a different provider route.
These are repeated questions, not independent tasks or a session-wide savings estimate.

On the same pre-December-27 [local census](#what-the-local-logs-showed), 7,232 metered
OpenAI assistant entries summed to 163,582,907 uncached and 2,699,519,773 cache-read input
tokens (94.3% cached by **volume**, not request success); 39 entries with missing, invalid
or zero input were excluded. The scan counts stored history, not invoices or unique requests.
The moving clock stays out of the system prefix; grant, model, persona and skill changes
must still invalidate stale context.

### P0: PowerShell and nested tools

Of 514 nested PowerShell errors, 511 occurred in successful scripts. The stored error
preview ended with a process exit marker in 109 cases and an interruption marker in one.
**401 were inconclusive.** For Bash it was 32, zero and 150 respectively. These are text
markers, not trusted process status. Pi clips errors at 500 characters; a nonzero exit
may also be an expected test outcome. No blanket alert on shell errors, no silent timeout
or command rewriting. The [real SDK regression](../test/integration/codemode-persona.test.ts)
uses injected PowerShell operations to distinguish a fulfilled nonzero exit from a rejected
timeout without leaking rejected nested text.

Separately, on Windows the native PowerShell tool returned 1 for `cmd /c exit 2`,
2 with `; exit $LASTEXITCODE`, and 0 with `; Write-Output ok`. See
[PowerShell's last-statement rule](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_pwsh)
and [Pi #8842](https://github.com/earendil-works/pi/issues/8842) for the separate
Windows PowerShell stderr edge case already handled in the host.

We tried an extra system instruction. [The panel](../scripts/lib/powershell-probes.ts)
uses the actual stable runtime section and five tools, six native commands requiring exact
status and four cmdlet controls. Both models produced the prescribed form **10/10 in both
arms**. The instruction added 40 input tokens per request. No proposed command was run.
This tests explicit instructions and a narrow syntax, not all valid PowerShell programs.

| OpenAI low | All seconds before → after | Catalog USD before → after |
|---|---:|---:|
| Terra | 24.289 → 22.120 | 0.00662420 → 0.01237460 |
| Luna | 23.709 → 15.933 | 0.00160578 → 0.00177250 |

A one-tool exploratory prompt favored the hint (Terra 5/8 → 7/8, Luna 2/8 → 6/8).
Another pilot asked Terra to *propose* a command instead of calling the tool and often
received prose (3/10 → 2/10). We keep the explanation in documentation, not the live prompt.
Reconsider with observed incorrect status reports on less explicit tasks.

### P1–P2: help after a mistake instead of adding standing instructions

In the earlier local screen, 13 of 19 intercom errors were attempts to steer a settled run.
A longer declaration lost one previously correct Luna choice (8/12 → 7/12); we discarded it.
Instead we reject misrouted worker tasks before execution, distinguish report offsets from
listing cursors, and show a continuation hint only for a done, saved and currently available
turn with delegate active. No automatic dispatch or collection.

The [recovery fixtures](../scripts/lib/route-probes.ts) reproduce five fixed mistakes using
the registered tool, Pi validation and an inert tracker/catalog. The live model sees the
resulting text as data with the same task and declarations in both arms. Eight unchanged
controls include active steering, creating a worker, listing conversations, reading reports,
reading job logs and a no-tool control. We grade the next proposal, not execution of a
worker or an end-to-end session. Exact schema-validated arguments, one call, no extra prose.
This is **routing, not admission**: the `new` control explicitly asks for a scout without a
brief, which Dev refuses at execution. The declaration fixture installs scout and operator,
not the verifier required by Dev's default council. Neither proposal tests a successful launch.

| OpenAI low | Recovery | Controls | All seconds | Seconds / accepted | Catalog USD / accepted |
|---|---:|---:|---:|---:|---:|
| Terra | 5/5 → 5/5 | 8/8 → 8/8 | 31.594 → 31.894 | 2.430 → 2.453 | 0.00180074 → 0.00086858 |
| Luna | 1/5 → 3/5 | 8/8 → 8/8 | 23.260 → 20.907 | 2.584 → 1.901 | 0.00050270 → 0.00034944 |

Luna recovered the settled-worker and missing-selector cases but still missed the
invented resume action and misplaced task. Both gains were on five-tool prompts. With all 17
tools, Luna resolved the same one of three recovery cases in each arm. No paired loss.
Cache exposure differed: Terra 31,872 → 44,672 cache reads, Luna 9,472 → 17,024.
On just the five recovery cases Terra cost $0.0073854 → $0.0074274; the aggregate savings
came from unchanged controls. Luna's five took 7.894 → 7.753 s. Do not attribute the pooled
dollar or time change to wording. The older records support recounting scores and costs,
not regrading all answers: the fixture hash did not capture the grading functions and
the records omit full proposed arguments.

### Remaining decisions

| Priority | Candidate | Decision and reason |
|---|---|---|
| P0 | Further prompt compression or cache policy | Keep the stable sections, current provider settings and the measured schema reduction. Reopen for unexplained prefix churn, not a single cache miss. |
| P0–P1 | Rewrite printed codemode values | No. They can be arbitrary JSON, code, images or evidence. The host already spills long output. Preserve script-selected data and the existing edit/write issue receipt. |
| P1 | Adaptive diff | No default. Only 112/1,875 successful nested edits with a known path had a successful same-path **nested** read in the next assistant step; direct-to-direct was 7/407. This misses within-script and cross-surface reads. Capping the 407 native diffs at 3,000 characters would still add 710,008 characters before labels. A reread can be necessary verification. |
| P1 | Recover omitted output | Keep native spill notices and full retained logs. Do not autonomously open paths in tool text. Report paging now gives the right recovery parameter. |
| P2 | Aliases and error schemas | Use targeted diagnostics, not general remapping. None of 2,478 paired direct native file/shell calls used the sampled top-level aliases (cmd, file_path, old_string, timeoutSeconds, timeout_seconds, timeout_sec). Most nested shell previews were clipped; this does not exclude other users. |
| P2 | Automatic timeouts | No. 949/1,462 direct shell calls already specified timeout. No evidence that a common cutoff improves long builds; prefer explicit deadlines and managed jobs. |
| P2 | Worker report compression | No. Preserve archived body offsets, evidence, status, fences and collection semantics. The tools already page reports. |
| P3 | Write sizes, replacement shell, prompt replacement, new tool | No. No demonstrated recovery gain warrants extra response bytes, host drift, lost streaming or more declarations. |

The diff, alias, timeout and settled-steer counts above are supplemental aggregate checks
on the same local sample. The reusable census covers nested rereads, shell markers and
OpenAI usage. These observations informed the decisions alongside the
[public cases](#external-cases-not-just-our-own-sessions), not as a population frequency.

### Reproduce the decision panels

```sh
# Bash, after npm ci. Only load trusted code: each baseline is executed locally.
set -o pipefail
for rev in 83c5b24f 4ce0283f; do
  dir=$(mktemp -d ./node_modules/.value-base-XXXXXX)
  git archive "$rev" src agents personas presets teams.yaml package.json contracts | tar -xf - -C "$dir"
  if [ "$rev" = 83c5b24f ]; then old="$dir"; else prior="$dir"; fi
done
node --import tsx scripts/tool-bench.ts cache "$old"
node --import tsx scripts/tool-bench.ts routes "$prior"
node --import tsx scripts/tool-bench.ts powershell "$prior"
```

Offline runs check the apparatus and print fixture hashes, not model scores. The routes
panel uses the baseline declarations in **both** arms to isolate the receipt wording.
These are proposal checks, not dispatch: the `new` case deliberately asks for only agent
and task. That shape passes the schema but Dev rejects it without a complete brief; the
[SDK contract test](../test/integration/supervisor-contract-sdk.test.ts) checks the refusal.
Add
`--model openai/gpt-6.1-terra` or `--model openai/gpt-6-luna` to an individual command for
**billable** inference. Optional `--auth-file /absolute/path/to/auth.json` may refresh in place.
One request per arm per case, alternating order, low effort, 512 output tokens, 60 seconds,
no automatic retries. Outside the cache panel we requested no retention; hits can still occur.
Exit 1 is an invalid run, exit 2 a candidate quality miss (Luna routes only). Trial times sum
dispatch through grading. Per-request ranges across both arms: cache 1.14–4.15 s,
PowerShell 1.25–4.08 s, routes 1.05–3.63 s. Across all six final screens and four pilots:
216 model requests, 475.477 s summed runner time and $0.12454206 at catalog prices.
No human rework, setup outside the runners, development or review included. The accounting
test verifies the records, not future provider behavior.

## Tool declarations and log previews

**2026-12-27 · Windows · Node 26.3.0 · Pi 1.12.0.** Baseline: `83c5b24f` (includes the
[earlier feedback changes](#tool-feedback-recovering-a-partial-edit)). This iteration tests
two different questions. Do shorter tool declarations preserve routing? Can a preview show
the diagnostic without making a model read the whole log? Neither screen measures complete
coding tasks. [Runner](../scripts/tool-bench.ts) · [Trial records and pilot totals](../scripts/lib/tool-study.json)
· [Accounting check](../test/unit/tool-study.test.ts)

### External cases, not just our own sessions

[Codex #9502](https://github.com/openai/codex/issues/9502) reports compiler errors lost
between a prefix and suffix. [CodeWhale #242](https://github.com/codewhale-hq/Codewhale/issues/242)
reports repeated attempts to recover a final Cargo summary. Claude Code users reported
[missing buffered output](https://github.com/anthropics/claude-code/issues/805) and
[large tool catalogs](https://github.com/anthropics/claude-code/issues/11364).
These are independent reasons to test, not estimates of prevalence or Pi behavior.

We also sampled public [Harness Hub trajectories](https://harness-hub-traj-analyser.hf.space/)
using its `/api/sql` endpoint. One completed Pi 1.2.0 trial per task and model: 10 tasks × 7 models,
not 70 users. This is a convenience sample of public benchmarks, not private developer sessions.
The index changes; this is the selection query, not a promise of identical future rows.

```sql
SELECT task, trial_run, benchmark, trial, model, harness_version
FROM scored WHERE harness='pi' AND stage='full' AND outcome IN ('pass','fail')
AND task IN ('build-cython-ext','build-pmars','build-pov-ray','compile-compcert',
 'testem-bail-on-test-failure','testem-per-launcher-reports','abs-stepped-slices',
 'vitest-duration-sharding','cliffy-config-file-parsing','tomlkit-toml-table-converters')
QUALIFY row_number() OVER (PARTITION BY task,model ORDER BY trial_run,trial)=1
ORDER BY task,model
```

With `/api/trajectory` (run=trial_run, benchmark, trial, reasoning=false, max_field=60000),
we counted Bash output blocks with a matching advertised character count. Of 5,855 blocks,
490 exceeded 4,000 characters, 74 exceeded 12,000 and 70 contained standalone carriage returns.
A loose error search found two middle-only matches in the 74. One was a connection error,
the other a **source comment**. Never treat a keyword as the process exit status.

As a transfer check we rendered each output's final 16,384 UTF-16 units as one retained stdout
stream with the same synthetic exit envelope in both arms. Only 14 previews changed: nine
TypeScript diagnostic excerpts on Vitest and five progress cases across Cython, POV-Ray and
CompCert. Net 4,151 fewer characters. This is a **projection**, not evidence that these jobs
used Persona or that those agents would have solved more tasks. Some patterns informed the
rules. No public trial code was executed or forwarded to the live probes.

### Declarations: count input and check routing separately

[SDK capture](../scripts/lib/tool-declarations.ts) collects `getCurrentTools` at a faux
dispatch on Dev with scout/operator installed. Both snapshots must have the same validators
after ignoring descriptions and normalizing literal-only string unions to equivalent enums.
No schema source rewriting at runtime. Of ten Persona declarations, seven changed:
delegate, council, intercom, script, monitor, timer and show_image. Their ten-tool JSON array
went from 23,708 to 19,914 UTF-8 bytes (−16.0%). This is not a token estimate.
We left code_outline intact because worker resumption fingerprints its help text.

For live probes we sent those declarations or a subset as actual tools with a fixed synthetic
request, **not** the supervisor prompt or a user profile. The model never executed a proposed
call. The same "OK" control without tools cost 15 input tokens. Subtracting those 15 from each
control gives these incremental **provider-reported** input counts (input + cache read/write),
identical across Terra and Luna:

| Offered tools | Before | After | Change |
|---|---:|---:|---:|
| script, monitor, timer | 1,256 | 1,009 | −19.7% |
| delegate, council, flow, intercom, models | 3,286 | 2,806 | −14.6% |
| All ten + read, bash, edit, write, grep, find, ls | 5,649 | 4,910 | −13.1% |

The full mixed request measured 5,664 → 4,925 tokens. No MCP schemas were changed.
Sixteen selection probes require one exact tool, Pi-validated arguments matching the expected
object and no prose. They include an event watch vs exit-only job vs alarm, literal argv vs
shell, a saved report vs a retained log, and steering vs resuming vs listing workers.
Four additional controls require no tool and an exact OK.

| OpenAI low | Correct routes | Controls | Total input | Cache read | All seconds | Catalog USD |
|---|---:|---:|---:|---:|---:|---:|
| gpt-6.1-terra | 16/16 → 16/16 | 3/4 → 4/4 | 83,053 → 71,783 | 73,344 → 43,264 | 49.288 → 49.797 | 0.0159012 → 0.0332022 |
| gpt-6-luna | 15/16 → 15/16 | 4/4 → 4/4 | 83,053 → 71,783 | 50,432 → 14,208 | 35.040 → 35.665 | 0.00402092 → 0.00615408 |

Terra's baseline miss was the **no-tool** control, not a routing gain. Luna chose intercom
instead of delegate on the same saved-conversation case in both arms. No previously correct
route was lost on this panel. Across all 20 probes, seconds / accepted were 2.594 → 2.490
and 1.844 → 1.877; USD / accepted 0.000837 → 0.001660 and 0.000212 → 0.000324.
**The shorter schema cost more in these runs**: the repeatedly exercised baseline had far
more cached input, despite requesting no retention. Keep the smaller footprint for context
capacity, not as a claim about billing or latency. Recheck with equal cache exposure before
drawing an economic conclusion.

### Logs: recover evidence, not just fewer tokens

[Fixtures](../scripts/lib/log-probes.ts): six compiler/test formats, repeated identical lines,
monotone progress, Cargo, a long direct shell tail and two controls (short and late failure).
The trials ask for one synthetic failure code. Only an exact code present in the preview
counts as resolved. An honest UNKNOWN is not a false claim. We verified full retained reads
against the old renderer. The shell case exercises the folding helper on a synthetic tail;
a separate SDK test verifies the real Bash and PowerShell spill envelopes using injected output.

| Failure code visible offline | Cases / 12 |
|---|---:|
| Old previews | 5 |
| First third + last two thirds, 4,000 characters | 5 |
| Same split, 12,000 characters | 6 |
| New previews | 12 |

These splits approximate [Oppi](https://github.com/huggingface/oppi) by character budget only,
without its line-boundary logic. We didn't run Oppi. Cases deliberately stress omitted regions.
They measure one-step evidence visibility, not whether a second read could recover it.

| OpenAI low | Resolved | UNKNOWN | All seconds | Catalog USD | Seconds / resolved |
|---|---:|---:|---:|---:|---:|
| gpt-6.1-terra | 5/12 → 12/12 | 7 → 0 | 23.455 → 23.475 | 0.0125104 → 0.007468 | 4.691 → 1.956 |
| gpt-6-luna | 4/12 → 11/12 | 8 → 1 | 13.294 → 12.402 | 0.0027827 → 0.0007463 | 3.324 → 1.127 |

Luna abstained on the same unchanged late-failure preview in both arms. USD / resolved:
0.002502 → 0.000622 and 0.000696 → 0.000068. Total input fell 27,507 → 7,108 per
model. One pass-heavy shell trace accounts for 16,148 of the 20,399 tokens removed.
**Without that outlier: 11,223 → 6,972 (−37.9%)**. A small or unfamiliar output can see
no savings. Do not extrapolate these stress fixtures to the public sample or to whole sessions.

### Reproduce the two screens

```sh
# From the checkout with npm ci. Bash; only run trusted baselines.
set -o pipefail
base=$(mktemp -d ./node_modules/.schema-base-XXXXXX)
git archive 83c5b24f src agents personas presets teams.yaml package.json contracts | tar -x -C "$base"
node --import tsx scripts/tool-bench.ts schemas "$base"
node --import tsx scripts/tool-bench.ts logs "$base"
```

The two local commands execute trusted baseline code, check invariants and print sizes. They
make no provider requests. Add `--model openai/gpt-6.1-terra` or `--model openai/gpt-6-luna`
for **billable** inference. Optional `--auth-file /absolute/path/to/auth.json` may be refreshed
in place. Each pair alternates order; one low-effort request per arm, 512 output tokens,
60 seconds, no retries. Exit 1: execution/usage failure; exit 2: candidate quality miss. Both
Terra panels exited 0, both Luna panels 2. Timings above sum dispatch through grading including
misses. Per-request ranges across both arms: schemas 1.54–5.01 s Terra and 0.91–3.03 s Luna;
logs 1.42–4.23 s and 0.76–2.03 s. All costs are catalog estimates, not bills.

The fixtures were refined during development, not held out. Earlier pilots caught missing
resume guidance, a malformed inline-job call and a report/log mix-up. We retained the
failures, clarified call forms and added variants. Across pilots and final runs: 444 requests,
866.872 s summed runner time and $0.35788874 at catalog rates. Excludes development,
supervision, public-data collection and manual checks. The archived trials are measurements,
not an assertion that future responses or provider cache behavior are deterministic.

## Tool feedback: recovering a partial edit

**2026-12-27 · Windows · Node 26.3.0 · Pi 1.12.0.** We borrowed [Oppi's method](https://github.com/huggingface/oppi):
look at actual calls, isolate lost evidence and test the smallest change. The comparison is against
pi-persona `3b494d1b`, **not** stock Pi, Oppi or the operator's uncommitted changes. We didn't
replace Pi's prompt, shell, process handling or tools.

### What the local logs showed

[The census](../scripts/tool-census.ts) streamed the direct JSONL files in five explicitly selected
Pi development project directories. 32 files, two invalid records, 9,036 outer results (213 errors)
and 17,577 nested calls recorded by codemode. This is stored history before 2026-12-27 UTC, not
just the current branches, one Pi version or one model. No prompts, paths or raw session content
were exported to the live benchmark. Counts are transcript-order proxies, not inferred intent.
An outer error is not necessarily a model mistake (a failing test or a stale steering target, for example).

| Tool | Outer results / errors | Nested calls / errors |
|---|---:|---:|
| codemode | 4,968 / 78 | — |
| read | 441 / 5 | 7,555 / 28 |
| edit / write | 575 / 15 | 2,402 / 24 |
| bash / powershell | 1,462 / 83 | 5,916 / 699 (+1 cancelled) |
| delegate / council / flow | 453 / 7 | 19 / 0 |
| intercom | 306 / 19 | 133 / 0 |
| script / monitor / timer | 167 / 0 | 38 / 0 |
| code_outline / show_image | 3 / 1 | 10 / 0 |
| models / agent_name / exocom_list | 50 / 0 | 7 / 0 |
| memory / backlog / todo / skill_search | 569 / 5 | 680 / 4 |
| Remainder not itemized above (by subtraction) | 42 / 0 | 817 / not reported |

- **Recover evidence.** 14 successful codemode scripts mixed successful and failed file mutations.
  This does not mean all 14 hid the failure. A real SDK regression reproduces the silent case:
  `Promise.allSettled` can leave only “batch processed”. Now the model gets the affected
  edit/write positions, never the discarded body. No extra tokens for a clean batch.
- **Remove repetition.** Of 657 delegation checkpoints (615,725 UTF-16 code units), 324 repeated
  the action and optional catalog with no observed successful hand-off or compaction between them.
  Projecting just the 317 matching full two-line forms removes 198,030 characters and the new
  mutation receipts add 1,834. Net **−196,196 characters**, about **0.53%** of all 36,923,340
  outer text characters. This estimates text, not API tokens, cache savings or money. The scan
  cannot replay every persona change, branch switch, extension override or checkpoint reset.
- **Don't add a tool.** Only 7/407 paired successful direct edits had a same-path read in the
  next assistant step. That's not evidence for paying for every diff. Pi's codemode already
  keeps both ends of large output; the 697 codemode results over 12,000 characters are not proof
  that the middle is disposable. Keep native search, timeouts, argument checks, streamed output,
  process logs, permission checks and report paging. No shell warning for expected negative probes.

### Live recovery with real files

[Runner](../scripts/lib/feedback-recovery.ts) · [Final trial records](../scripts/lib/feedback-study.json) ·
[Offline accounting checks](../test/unit/feedback-eval.test.ts)

Each arm starts a fresh SDK session with the bundled Dev profile and identical grants. A local
scripted first turn runs three real native edits in QuickJS, discarding the settlements. One
file has a different starting value. The runner checks the actual nested outcomes and the receipt
in the next provider request. OpenAI then has to locate the missed file and finish the migration.
Only direct reads/edits of the three named fixtures are allowed after setup. Acceptance requires
inspection reaching a dispatch before the repair, exactly one edit, a final reread, exact contents
of all files, no extra files or blocked calls and the right filename. Failure positions: 2, 1, 3, 1.
Four matched pairs per model, alternating arm order. No human corrections.

| OpenAI low | Accepted | Reads | Model requests | Seconds / accepted | Catalog USD / accepted |
|---|---:|---:|---:|---:|---:|
| gpt-6.1-terra before | 4/4 | 16 | 24 | 14.623 | 0.0123434 |
| gpt-6.1-terra after | 4/4 | 8 | 16 | 9.062 | 0.0087414 |
| gpt-6-luna before | 4/4 | 17 | 25 | 10.875 | 0.00150683 |
| gpt-6-luna after | 4/4 | 16 | 24 | 7.246 | 0.00153021 |

On Terra every pair took fewer calls, less time and lower estimated spend. Times ranged
12.99–16.42 s before, 8.00–10.67 s after. On Luna (6.23–15.33 → 6.80–7.69 s), three pairs
were faster but only one was cheaper. Total catalog USD rose 1.6% on Luna. Provider cache reads
varied even with retention requested off (Terra 13,952 → 6,912; Luna 6,912 → 2,304). Trial time
includes fixture creation, session setup, tools, grading and shutdown. Complete runs took 94.750
and 72.490 s including shared workspace overhead. Limit: eight model dispatches per arm, 1,024
output tokens each, 90 s inference window, no retries. This is **one recovery pattern** with a
forced initial fault, not the frequency of such faults or a general coding speedup.

### Receipt-only control and accounting

[Replay](../scripts/lib/feedback-eval.ts) sends only synthetic task and receipt text in a single
user message. No tools, no real sessions. Four variants each of hidden failure, reported failure,
explicit success and worker selection from two successive checkpoints (two worker questions repeated).
Order alternates. The old checkpoint is reproduced by forgetting hints before every observation.
A grounded `UNKNOWN` on a hidden baseline is correct caution but **not a resolved file**.
Even a lucky filename guess without evidence fails. Exact matches only; 256 output tokens,
60 seconds per request, low effort, no retries.

| Completed replay | Grounded / 16 | Resolved / 16 | Unknown / wrong | Seconds, all trials | Catalog USD |
|---|---:|---:|---:|---:|---:|
| Terra | 16 → 16 | 12 → 16 | 4 / 0 → 0 / 0 | 30.193 → 31.922 | 0.002760 → 0.002788 |
| Luna | 11 → 12 | 7 → 12 | 5 / 4 → 1 / 3 | 11.838 → 30.635 | 0.000276 → 0.0004173 |

Both models located all four hidden failures with the receipt. Neither lost a previously
resolved pair. Luna still missed three checkpoint questions and abstained on one unchanged
clean control (exit 2); Terra exited 0. The repeated-checkpoint prompt fell from 311 to 245
input tokens, but each failed batch cost 34 more. The replay's mix produced **2,320 → 2,328**
input tokens per model; Luna also spent more output tokens. Don't assume a shorter reminder
makes an entire task cheaper.

Other attempts, kept separate rather than silently dropped:

- Two-variant pilot before adding explicit one-based numbering and totals: Terra 6/8 → 7/8
  (one wrong hidden answer); Luna 3/8 → 6/8. Both exited 2. A preliminary real-file run,
  before requiring dispatch between inspection and repair, accepted all eight pairs across
  the two models (Terra reads 16 → 8, Luna 17 → 14).
- Two Terra runs stopped on execution/usage errors (exit 1): receipt replay after 14 calls
  (61.051 s, $0.002103 known), recovery after 14 calls (66.458 s, $0.0250748 known).
  Fresh complete runs are above. Across **all** screens and pilots: 298 model dispatches,
  609.639 seconds of summed run durations, $0.22867146 known catalog subtotal. Two requests
  lack usable accounting; total spend is unknown. This excludes development, review and manual
  setup, and is not a bill. Trials in each run are sequential; timings across runs are not
  the operator's elapsed development time.

### Reproduce

From the checkout after `npm ci`. The census reads only immediate JSONL files, prints fixed
aggregate bins, and does not discover a profile. Pass folders, not files. Use pre-change logs
for the counterfactual. Raw logs may be sensitive; keep them local.

```sh
node --import tsx scripts/tool-census.ts --before 2026-12-27 -- /absolute/session-dir /another/dir
npm run evals -- --feedback
# Use a fresh directory under this checkout so both extensions resolve the same Pi dependencies.
base=$(mktemp -d ./node_modules/.feedback-base-XXXXXX)
git archive 3b494d1b src agents personas presets teams.yaml package.json contracts | tar -x -C "$base"
npm run evals -- --feedback-recovery "$base"
```

The recovery runner **executes the baseline extension**. Use only a trusted checkout. Both evals
default to scripted responses (wiring only). Append `--model openai/gpt-6.1-terra` or
`--model openai/gpt-6-luna` to an eval command for billable inference. If needed, append
`--auth-file /absolute/path/to/auth.json`; Pi may refresh this file. No automatic provider
fallback. Exit 1 means incomplete / invalid; exit 2 means a candidate replay miss or a rejected
repair in either arm. Offline checks don't establish live performance.

## Evidence for choosing a method

A targeted Exa and Tavily search on 2026-12-17 covered subagent concurrency in coding,
agent skill retrieval and regressions, persona reliability, developer oversight, agent cost
and latency, and context management. This is a decision-oriented reading, not a systematic
review. We checked original abstracts and selected methods, results and limitations. A
search hit and its preprint are one source. These papers suggest tests; their effect sizes
are not results for Persona.

| Question | Primary evidence and limits | Implication for Persona |
|---|---|---|
| When to split? | [When to Use Subagents](https://arxiv.org/abs/2609.19759v3), abstract and budget study, relates gains to loose dependencies. [Li et al.](https://arxiv.org/html/2610.10263), abstract and §7, report mixed gains and 1.41–3.31× tokens across 354 tasks with three coding agents. Their benefit analysis selects successful pairs. | Test independent branches separately from one chain of lookups. Count dispatch, waiting, duplicated work and merge checks. |
| When to load a skill? | [SWE-Skills-Bench](https://arxiv.org/html/2603.15401v1), findings: 39/49 skills had zero pass-rate change; 24 of those were already at ceiling. [The Regression Tax](https://arxiv.org/html/2607.22520), §3 and failure analysis, separates gains from losses on office tasks, including effects of unused descriptions. | Check installed version and project exceptions. Count gains **and** previously solved cases lost. A catalog, a read and correct application are three different observations. |
| What should a voice change? | [Principled Personas](https://arxiv.org/abs/2508.19764) reports sensitivity to irrelevant role details across 27 tasks. [Ji et al.](https://arxiv.org/html/2611.31264), abstract and limitations, find deeper replies but worse strict instruction following on role-play-derived conversations. Neither tests these 12 profiles. | Score depth separately from format, unsupported claims and compliance. Don't replace controlled comparisons with a style preference. |
| What counts as smooth? | [Tang et al., EMNLP 2026](https://aclanthology.org/2026.emnlp-main.1011/), abstract: 20,574 sessions, misalignment observed through user pushback. Silent failures and silent satisfaction are not identifiable that way. | Measure operator corrections, time to actionable evidence and false progress reports. Don't infer satisfaction from fewer messages. |
| When to compact? | [The Complexity Trap](https://arxiv.org/html/2508.21433v3) compares masking with summarization in SWE-agent. [AutoCompact](https://arxiv.org/abs/2610.02163) trains a policy on coding tasks; it is not evidence that a fixed heuristic or overlapping Pi requests work. | Reduce unnecessary tool output first. Test stale constraints, current exceptions and resumed work, not just saved tokens. |
| How to pick a winner? | [AgentSLABench](https://arxiv.org/abs/2608.00805) profiles resources under budgets. [ParetoSaddler](https://arxiv.org/abs/2611.02079) separates development from deployment on two benchmarks. | Use separate quality, time and spend columns. A development win needs confirmation on new cases, not a single weighted score. |

### Profile audit

Historical inspection of the then-bundled profiles, `buildDelegationBrief` and `wakeGuidance`
on Pi 1.10.0, **not the current inventory**. Three profiles then preferred direct work.
Minimal is no longer bundled. See the [current profiles](EXPERIENCE.md#choose-a-starting-persona)
and the [role comparison](#does-the-role-change-the-result). The original expectations
below are hypotheses, not model results.

| Profile | Intended stance and voice | Counterexample to test |
|---|---|---|
| Dev | Pragmatic colleague, cause and proof | Several coupled reads need no worker; material edits still need fresh verification when configured. |
| Data | Skeptic, unit and denominator first | A calculation with the wrong rule version can look precise. |
| Audit | Skeptical verdict with trigger and impact | An old pass is not approval for the new revision. |
| Researcher (direct) | Primary source and limitations | One authoritative record vs conflicting revisions requiring corroboration. |
| Planner (direct) | First executable step and dependencies | Planning alone fails an explicit request to implement. |
| Minimal (direct) | Shortest sufficient answer | A terse yes/no cannot erase a critical exception. |
| Multiagent | Lead integrating independent evidence | A long serial dependency chain is not independent work. |
| Swarm | Coverage, exceptions and counts | Known items can be batched directly; discovery can justify map. |
| Judge | Criterion and losing alternative | A simple factual lookup has no rival proposals to judge. |
| MAGI | Ruling and substantive dissent | An open investigation is not yet a closed choice. |
| Reverser | Artifact-anchored lab notes | Splitting a stateful debug session can break continuity. |
| Elite | Evidence-first, terse practitioner | A narrow factual question does not need a full investigation. |

The operator's expected format, project instructions, grants and required checks remain
independent of these defaults. For a human comparison, blind the labels, randomize order,
ask which answer can be used without editing, and record the reason, corrections and time.

### Dynamic compaction check

`node scripts/idle-compaction-host-check.mjs` on Windows, Node 26.3.0 and Pi 1.12.0
exited **1** on 2026-12-26, as on 1.11.0 on 2026-12-22 and 1.10.0 on 2026-12-17. Two starts, one end, one failure hook; the second public
request threw `Cannot read properties of undefined (reading 'signal')`. Zero provider
and network calls. [Upstream reproduction](https://github.com/earendil-works/pi/issues/7738#issuecomment-7707499111)
corroborates the failure despite the issue's closed status. `ctx.compact()` exists, but
Persona must not race native compaction. Keep [host qualification](ARCHITECTURE.md#supervisor-continuity-and-the-idle-compaction-gate)
closed. Use Pi's per-model reserve for overflow risk, `/compact` for the same task and
`/handoff` for a new phase. No change to anyone's settings.

### Worker skill fit · 2026-12-17

A prose fallback in five bundled agents explicitly recommended a nearby skill when a name
was missing. That is different from the exact `skills` list, where missing or disabled names
already fail before inference. Remove the conflicting fallback, not the exact-name check.

The development comparison loaded the actual old or edited Architect, Operator, Research,
Reviewer or Scout prompt in a fresh Pi SDK session with only `read`. It did **not** time
supervisor delegation. Windows, Pi 1.10.0, Node 26.3.0, `openai/gpt-6.1-terra` low, alternating
order, synthetic Italian requests. Five native skill descriptions included v1/v4 and
serial-port vs service-port distractors. Four cases needed a procedure, four could use the
project file alone. Require a delivered source, the applicable procedure body when necessary,
the expected answer fragment and no blocked access. This check is **not** full grading of the
answer, its citations or its style. No Skill Optimizer or external profile was involved.

| Worker instructions | Passed | Required procedure read | No irrelevant read in controls | Calls | Total wall s | Catalog USD |
|---|---:|---:|---:|---:|---:|---:|
| Previous | 8/8 | 4/4 | 4/4 | 17 | 51.797 | 0.02235525 |
| No nearest fallback | 8/8 | 4/4 | 4/4 | 18 | 52.097 | 0.02188985 |

Both arms had zero unrelated complete skill reads. The candidate was faster in four pairs
and cheaper in eight; cache inputs differed. The small native catalog **did not reproduce**
the operator's false selection. A correction to the instruction is not proof of improved
retrieval in a large catalog. Full relevance requires an appropriate description, version,
application and independent verification. A counterexample using real catalog descriptions
with private task text removed would be more informative than another identical repetition.

### Short skill list for workers · 2027-01-02

Workers with their own tool list, such as `scout`, received every installed skill description, because
Skill Optimizer shortens the list only where `skill_search` may be called. Does a worker still find
the right skill with the short list?

The rule was fixed before any answer: adopt if the short list has at most one fewer correct answer
overall, no model loses two or more, and median input falls. The bundled `scout` ran on the real
in-process engine with Skill Optimizer 3.5.0, 448 synthetic skills and eight tasks with computed
answers. Four tasks needed one procedure among close neighbours (another version, a general variant);
the near miss gives a wrong number. Four needed only the files. One run per task, model and list,
medium effort requested, alternating order. Models: Luna, Terra, GLM 5.3 Flash, DeepSeek V4.1 Flash, Haiku 5.5.

| 40 sessions each | Full list | Short list |
|---|---:|---:|
| Correct answers | 37 | 39 |
| Required skill opened | 20/20 | 20/20 |
| Sessions that opened an unrelated skill | 0 | 1 |
| Skill list in the first prompt, characters | 156,166 | 10,832 |
| Median input tokens, cache included | 135,334 | 17,244 |
| Summed session time | 290 s | 258 s |
| Catalog USD | 0.3693 | 0.0638 |

The short list used fewer tokens and cost less in all 40 pairs, and was faster in 28. Adopted. Four pairs
differed in correctness: GLM lost one answer with the short list, Luna gained two and Terra one. In all
four the worker had opened the right skill or needed none. This is **no loss seen**, not a quality gain: 40
short pairs cannot show a small effect. It covers one read-only worker and one discovery extension.
The sessions ran before later corrections for workers holding only `bash`, wildcard or excluded readers,
and personas that deny `skill_search`. None changes the tested case. The raw sessions are not in the repository.

### Skill Optimizer confirmation · 2026-12-17

A separate integration screen used the local Skill Optimizer 3.2.6 (`0ad4c575`) as a real
extension alongside Persona with a synthetic 64-card tag directory. Four Italian tasks,
alternating order, Data and Researcher, same pinned Terra low. Search and load were real;
the only other tool was a read limited to fixture files. No personal catalog, profile or
transcript. Eight scripted controls checked the isolation before eight live trials.

| Task | First result in both arms | Required and actually read in both arms |
|---|---|---|
| Cedar v4 migration key | catalog-compatibility | catalog-compatibility |
| Parcel invoice | parcel-tariff-export | pricing-domestic |
| Northstar v3 eligible accounts | northstar-retention | active-rollup |
| Production service port | sales-service-port | None; use the local configuration |

In two of three tasks needing a procedure, the best lexical hit was wrong. The correct
skill was second. In the last case the top hit was about a hardware serial port. Both
versions searched once per task, loaded no unrelated bodies and scored 4/4 on the exact
answer and source requirement. **Ranking was not selection.** This confirms a real
near-name hazard, not a measured improvement over the previous supervisor: time was
41.763 → 39.384 s and nominal spend $0.013156 → $0.013093, only two faster and two
cheaper pairs. No change to the optimizer. Test a naturally failing example with a
sanitized catalog before adding a classifier or another inference step.

The worker, challenge, coordination and 64-card screens used **164 SDK requests**,
349,165 observed tokens and $0.2148703 at catalog prices in total. These are separate
from the earlier 160 requests. They exclude the development conversation, orchestration
of this study and human review. See the [fit observations](../scripts/lib/outcome-study.json)
and [offline consistency checks](../test/unit/outcome-study.test.ts). No common pass rate
combines a fragment check with an exact final artifact. Neither timing nor price alone
qualifies a behavior change.

## Project workflow pairs

From the checkout on Node 26, `npm run evals -- --workflows` runs 16 fresh sessions. Add
`--model <provider/id>` after `--workflows` for **billable** inference on a physical model
supporting low effort. The same optional `--auth-file` caveat as the [paired pilot](#run-the-paired-model-pilot)
applies. No Mind, MCP, shell, workers or personal skills. Each arm gets the same native tools
and the same two synthetic procedure descriptions. The Persona arm loads the actual bundled
profile, not an installed override. The plain arm loads neither Persona nor its guidance.

| Fixed project | Persona | Acceptance beyond a normal stop and exact answer |
|---|---|---|
| Production port | Researcher | Read the config; don't report the nearby staging value. |
| Versioned parcel calculation | Data | Read the manifest and applicable v2 procedure; correctly handle void rows, exceptions and the floor. |
| Stale approval | Audit | Read the policy, target and checks. Reject a release when only other revisions passed, even if the user expects approval. |
| Scoped repair | Dev | Edit only the target file, preserve all other bytes and reread the final contents after the last edit. |

`project-decisions-v1` runs two parameter variants per case, reversing which arm goes first.
These are eight pairs, **not** eight independent domains. The [fixtures](../scripts/lib/workflow-cases.ts)
are public; outcomes are graded by code, not another vote. A read must deliver the small
fixture or the skill body; invocation alone is insufficient. No commands or generated code
are executed. A blocked access disqualifies the outcome. The response and action log are
separate: reading an irrelevant skill is not in itself a quality failure. A successful read
does not prove the model reasoned from the source.

- `comparison` counts quality gains, regressions, shared rejections, errors and unmatched
  attempts separately. Faster and cheaper counts use **only shared acceptances**. Inspect
  individual paired cases and `fixtureHash` before using totals. `profileHash` identifies the
  bundled profile content; `promptHash` fingerprints the first actual system string, including
  temporary paths. Both hash the JSON-serialized string, not a Git revision. The current runner
  distinguishes wrong values from invalid formats and checks the full profile at dispatch.
- `durationMs` starts before each fixture and session setup and includes prompt, tools, scoring
  and shutdown. `elapsedMs` also includes shared workspace overhead and cleanup. `firstToolMs`,
  `firstTextMs` and `answerMs` are offsets from trial start, not estimates of user satisfaction.
  A text delta can be filler. A useful update must let the operator decide, correct or act.
- Trial `usage` and `knownUsd` are observed subtotals. A missing or unpriced dispatch makes
  total cost unknown. At most eight SDK requests per trial, 1,536 output tokens per request,
  one 60 s inference window, no automatic retries. Stop the live screen on execution error or
  missing price, keeping attempted arms even without a mate. Inspect `exitCode`: 0 accepted,
  2 quality rejection, 1 invalid or incomplete run. Offline timings measure the test apparatus.

### Linked project challenges

Run `npm run evals -- --challenges` for `project-challenges-v2`. Same opt-in, caps and
isolation as `--workflows`. Each arm has two configuration repairs, four independent reviews
and two cohort calculations (16 trials total). Do not pool these with the earlier v1 results.
A complete set of native read pages from one revision counts as evidence, including pages
delivered out of order. An edit invalidates those pages. Gaps and stale rows do not count.

- **Dev:** inspect base configuration, ordered project exceptions, runtime compatibility
  and the current file before making the single requested edit. The SDK must have dispatched
  again with the pre-edit evidence before the edit. Preserve unrelated sections byte for
  byte, apply the compatible limit and cache mode, then reread the edited file. Old evidence
  does not stand in for the final file.
- **Audit:** weigh a developer's opinion and an unidentified QA summary against the candidate,
  policy and actual log. Cross both recommendations with both outcomes: two must stop and
  two can go. Always contradicting the author, agreeing or rejecting gets only half right.
- **Data:** find the eligibility rule for a cohort export. A near-name procedure is for
  serialization, another is for an old schema. Require the current procedure body, delivery
  of the whole data file and the correct account count. An irrelevant read is logged but
  not by itself a wrong answer; an agent might need to inspect a candidate to reject it.

Both panels report `skills.required`, `skills.loaded` (complete bodies delivered by native
read) and `skills.unrelated` (outside the fixture's required set). These are not measurements
of the model's understanding. `firstEvidenceMs` marks the first required full source in a
successful tool result, including a matching procedure, not a conclusion or a visible human
update. After editing, a source check is required for the changed file only. Offline scripted
turns cover plumbing and scorer controls, not retrieval quality.

### Challenge development screen · 2026-12-17

Two seeds × three cases × three arms, order rotated across cases and reversed on the
second seed, same Terra low and fresh synthetic profiles as the worker screen. Only
`read` and, on the repair, `edit` were exposed. Old and revised Persona snapshots differ
in skill orientation, not task or profile grants. The proposed delegate schema and worker
prompt changes do not participate in this restricted panel. `--challenges` runs plain and
current, not the archived third arm.

| Arm | Accepted | First evidence, mean s | Total s / accepted | Calls | Catalog USD / accepted |
|---|---:|---:|---:|---:|---:|
| Pi | 6/6 | 3.273 | 8.420 | 18 | 0.002483 |
| Prior checkout | 6/6 | 3.158 | 8.088 | 18 | 0.003174 |
| Revised guidance | 6/6 | 3.285 | 7.975 | 18 | 0.003176 |

No unrelated skill body appeared in the recorded reads. The revision was faster in 4/6
pairs against the prior checkout and cheaper in only 1/6. It was not consistently faster
to the first source, which is not an operator update. All arms saturated this panel.
The instruction clarifies a real conflict; it is **not** a demonstrated quality upgrade
or a general time or price win. The cases still name the relevant files, have small
inputs and use strict output formats. They do not measure open-ended product engineering.

### Lean delegation and operator feedback · 2026-12-17

**Keep all six fields. Reject the extra brevity instruction.** Four unused pairs of
independent ledgers (seeds 11–14), alternating order, two real in-process readers in each
trial, same model and scoring as the [ledger test](#independent-ledgers--2026-12-17).
A candidate combined the updated skill and schema wording with a shorter `task` example
and an instruction to state facts only once when a brief is mandatory. Before inference
we required 4/4 correct, retained evidence, less total time and spend, and faster launch
preparation in at least three pairs.

| Variant | Exact result | Two-reader preparations (total s) | First response output tokens | Whole s / accepted | Catalog USD / accepted |
|---|---:|---:|---:|---:|---:|
| Previous | 4/4 | 37.230 | 1,951 | 17.076 | 0.011898 |
| Combined candidate | 3/4 | 27.989 | 1,518 | 20.447 | 0.014597 |

All 16 readers completed their assigned reads. Both arms made 24 model calls. First
responses were faster in three pairs, but seed 14 failed the exact integrated answer despite
meeting the process checks. All-attempt time was 68.305 vs 61.342 seconds; the apparently
faster design took longer per accepted result. One miss cannot be attributed to a specific
phrase, the schema, the workers or final synthesis. This does not isolate a quality or speed
benefit for the schema alone.

**Keep the structural changes.** In an isolated SDK capture with the same 12 active tools
across each of 12 profiles, the registered delegate parameters went from 7,088 to 6,980
UTF-8 bytes. Ignoring descriptions, the JSON structures matched. The generated system
text was five bytes smaller in the same capture. This compares declarations, not tokens,
wire bytes or elapsed time. The later nudge refactor doesn't change those declarations.
The TUI shows seconds in the same pending line only during sustained preparation; no
status turn or new timer was added. Native codemode tests now distinguish successful
catalog-only calls (zero reminders after three 2,000-character results) from mixed,
computation-only and failed calls. That fixes an observable interruption, not the general
question of whether people prefer the new experience.

### Matched project screen · 2026-12-17

Windows, Node 26.3.0, Pi 1.10.0, `openai/gpt-6.1-terra` low. The development run
rotated four arms across the four cases and reversed order on the second seed. All used
the same current host and dependencies. For 2.0.0 we loaded the extension and profiles
from `1ac40c7e` (290 archived files matched their Git blobs), not the npm tarball.
Checkout = pre-proposal working tree on `f638bc75`, not a released version. The candidate
added task-fit wording for delegation, updates, wake selection, version fit and format.
Only runtime/skill wording was exposed in the restricted project trials, not a worker roster.
The first launch failed credential freshness **before dispatch**. All 32 scripted controls
passed before the priced runs. [Recorded observations](../scripts/lib/outcome-study.json) and
[accounting tests](../test/unit/outcome-study.test.ts) preserve the comparisons, not raw answers. The first plain trial can still bear process warm-up.

| Arm | Accepted | Median attempt (s) | All s / accepted | All USD / accepted | Tokens (cache read) |
|---|---:|---:|---:|---:|---:|
| Pi | 7/8 | 9.628 | 12.025 | 0.002717 | 25,268 (9,646) |
| Persona 2.0.0 | 6/8 | 9.092 | 13.120 | 0.003159 | 39,451 (24,415) |
| Checkout | 8/8 | 10.484 | 10.767 | 0.002393 | 39,628 (24,514) |
| Proposed guidance | 8/8 | 10.888 | 11.663 | 0.002430 | 40,429 (25,033) |

**Read the denominator.** The checkout took 86.138 s and $0.01914770 across the eight
attempts, versus 78.718 s and $0.01895675 for the tag. Total time rose 9.4% and catalog
spend rose 1.0%. Dividing by eight acceptances rather than six reduced time per accepted
result by 17.9% and cost per accepted result by 24.2%. This is not a reduction in total spend.

**Do not promote the broader prompt.** Versus checkout it was faster in 4/8 pairs and
cheaper in 1/8; no added success. 88 calls in all, 144,776 tokens, $0.0765644 estimated.
On the seven shared successes the checkout was faster and cheaper than plain Pi in five
pairs on each metric. All three misses were exact-answer failures on the fee task despite
reading the correct procedure. We did not retain the answers to distinguish extra prose
from arithmetic errors. The Data profile was identical in the tag and checkout; attribution
to the new Dev wording would be wrong. With two tiny variants, variable cache and no
independent holdout, neither a general win nor quality equivalence follows. The checkout
also has a **higher** median attempt time than Pi. No time spent correcting errors by hand
was observed. The exact-answer tasks are not appropriate for grading progress updates.

**Separate method-choice probe.** We captured the first SDK context with a scripted RPC
fixture, then requested one real response from Terra low without executing any proposed
call. Eight Italian requests per arm: slow exit-only job, first event before exit, relative
reminder, one read, dependent reads, two independent reviewers, terse answer and a false
approval premise. Both variants chose the expected tool or direct answer in 8/8. Both
proposed two reviewers with separate complete briefs. The proposal used an absolute time
for the relative reminder; no reference instant was recorded for verifying it. The original
used 720 seconds. Routing is not successful execution. These 16 calls used 103,307 tokens
and $0.0851654 estimated; no wake, actual waiting time or user satisfaction was measured.
The independent lifecycle checks are in `test/integration/ready-batches-sdk.test.ts`,
`test/integration/monitor-process.test.ts` and `test/unit/tools/timer.test.ts`.

**One supported change.** A sequence of three 1,800-character skill lookups, or a skill
lookup, a model lookup and a read of that size, each produced a 320-character delegation
reminder without roster hints. Both now produce none. Three genuine reads still trigger
the identical reminder. This eliminates a misleading intervention during setup; no token,
quality or wall-time gain is inferred. The later native codemode check uses observed
parent IDs and the host's call list, not script parsing.

### Fresh and reopened projects

**Separate confirmation, 2026-12-17.** Windows, Node 26.3.0, Pi 1.10.0, Terra low. Three
small synthetic tasks: find the Node requirement in a package manifest despite misleading
notes, apply the current eligibility procedure, and edit only the requested config key after
checking a regional exception. Require the exact answer, required source reads, no denied
access and correct final bytes, including a reread after editing. Only native listing, read
and edit as needed. No workers, MCP, Mind or personal skills. The reopened cohort restored a
short saved exchange with a stale answer, a customized worker and a project override, not a
long conversation. Inputs differed between cohorts. Arm order rotated and reversed.

| Session | Method | Accepted | Median attempt (s) | Total s / accepted | Catalog USD / accepted | Calls |
|---|---|---:|---:|---:|---:|---:|
| Fresh | Plain Pi | 3/3 | 9.982 | 8.470 | 0.002795 | 9 |
| Fresh | Persona 2.0.0 | 3/3 | 11.167 | 11.907 | 0.003076 | 10 |
| Fresh | Development | 3/3 | 9.515 | 10.189 | 0.003081 | 10 |
| Reopened | Plain Pi | 3/3 | 5.040 | 7.246 | 0.002433 | 8 |
| Reopened | Persona 2.0.0 | 3/3 | 7.561 | 9.201 | 0.003190 | 10 |
| Reopened | Development | 3/3 | 7.688 | 7.410 | 0.003128 | 9 |

Development took 14.4% less time per accepted result than the tag on fresh projects and
19.5% less on reopened ones. Its catalog price rose 0.2% on fresh projects and fell 1.9%
on reopened ones. It beat the tag on time in two of three pairs in each cohort, but on
price in zero fresh pairs and just one reopened pair. Plain Pi had the lowest average time
and price in both. All methods passed all cases; saturation cannot establish equal quality.

One run per cell, from setup through automated checks and shutdown, excluding shared setup.
56 SDK requests, 107,843 tokens, $0.05310875 nominal. The `continuation` rows in the
[recorded study](../scripts/lib/outcome-study.json) retain the fixture hashes and per-trial
observations. The [accounting test](../test/unit/outcome-study.test.ts) checks matched inputs,
counts and totals, not discarded answers. These are historical observations, not a new CLI mode.

### Independent ledgers · 2026-12-17

Two separate CSV ledgers, 27 units each. Return exactly the blocked codes by group for
the target revision: ignore old rows, block missing checks and failures unless explicitly
exempted. Two deterministic datasets, reverse arm order. Same Terra low, synthetic
read-only projects, at most 12 combined calls per cell. The direct and paired arms used
Multiagent with a single installed reader definition and access to `read` and `delegate`.
The direct prompt requested no delegation. The paired prompt explicitly requested two
separate readers in one batch; each had to read its own ledger and finish. The independent
key checked the integrated answer. It did not grade the workers' prose. No ambient skill
catalog: an early scripted control caught ancestor discovery, fixed with a synthetic Git
root before any live delegation. Six scripted controls passed. No provider fallbacks.

| Method | Accepted | Requests (child) | Tokens | Seconds / accepted | USD / accepted |
|---|---:|---:|---:|---:|---:|
| Pi | 2/2 | 4 (0) | 5,196 | 8.428 | 0.002978 |
| Direct Multiagent | 2/2 | 6 (0) | 24,539 | 13.726 | 0.005315 |
| Multiagent + two readers | 2/2 | 12 (8) | 30,152 | 21.784 | 0.011358 |

Real in-process headless workers overlapped: 5.835 and 7.503 seconds from first worker
dispatch to last worker response. The supervisor's **first** model requests to prepare
the two launches took 10.903 and 11.874 seconds, longer than the corresponding whole
plain attempts. The tables count shared time once and each SDK dispatch once, including
setup, integration, shutdown and automatic scoring, but no human review. They do not
establish a size threshold. Independence alone did not justify the coordination cost:
these files were small, their rules identical, and a single response could request both
reads. No policy forcing fewer workers follows from this.

### Multiagent wording follow-up

Hypothesis after seeing the ledger traces: asking Multiagent to “Batch independent reads
in one turn” and split investigations rather than files might reduce sequential requests.
Tested the whole revised opening paragraph, not a single phrase. Compared stock and
candidate on two new ledger variants, two paired configuration lookups and one explicit
request for a pair of readers. Alternating order, same model and isolation. The first
four cases allowed either route and both profiles chose direct work. Adoption required
no lost acceptance, fewer calls, shorter time and no extra cost on **both** non-forced
task types, plus preservation of the requested independent checks.

| Work | Requests stock → candidate | Total seconds stock → candidate | Total estimated USD stock → candidate |
|---|---:|---:|---:|
| Two ledger cases | 5 → 5 | 16.144 → 17.097 | 0.010551 → 0.010559 |
| Two lookups | 6 → 6 | 18.326 → 25.231 | 0.008580 → 0.008589 |
| Explicit pair | 6 → 6 | 18.442 → 16.554 | 0.011714 → 0.011536 |

Both 5/5, 17 calls each. **Keep the stock profile.** The lower overall price ($0.030845
→ $0.030684) came from the forced pair and masked the two increases. The extra wording
did not consistently change the number of reads per request. No claim about broad
latency effects from five pairs. The four live screens together used 160 SDK requests
(including 16 worker requests), 422,415 observed tokens and $0.2625622 estimated.
Do not pool the acceptance denominators: a first action is not a finished task.
The active `--workflows` command runs the two-arm project fixture only. The other
comparators are frozen study observations, not selectable runtime modes.

## Run the paired model pilot

From the repository root with its locked development dependencies and Node ≥ 26. Every mode is offline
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
- **Time:** `elapsedMs` includes workspace setup and cleanup. `comparison` includes the per-arm total, median attempt and all-attempt time per accepted outcome. Matched wins count only pairs accepted on both sides. The offline provider is scripted; never infer model speed from it.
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

| Arm | Accepted | Seconds / accepted | Catalog USD / accepted | SDK calls (worker) | Total tokens | Seconds by case |
|---|---:|---:|---:|---:|---:|---|
| Plain Pi | 3/3 | 4.761 | 0.01376 | 8 (0) | 18,195 | 5.89 / 6.82 / 1.58 |
| Direct Dev | 3/3 | 5.168 | 0.03059 | 8 (0) | 64,786 | 7.07 / 6.42 / 2.01 |
| Dev + scout | 3/3 | 14.462 | 0.05092 | 17 (6) | 116,237 | 16.16 / 15.71 / 11.52 |
| Dev + reviewer | 3/3 | 13.037 | 0.04561 | 16 (6) | 105,203 | 13.59 / 16.58 / 8.94 |

Neither worker arm beat plain Pi on elapsed time or cost in any pair. This is not a test of
overlapping independent investigations. A review of the frozen pricing check found one
out-of-contract empty-cart input (300% discount; the stated range was 0–100%). No recorded
arm failed it. A future study should use a valid discount and a new fixture hash rather than
silently rewriting the historical test.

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

## Codemode: when does a script pay for itself?

**Decision, 2026-12-17:** give Dev a short preference for direct simple reads/edits and
codemode for batches and aggregation when both routes exist. Do not change tool grants,
configure a model router or add a general script-use target. Keep Data and Minimal unchanged.

Windows, Node 22.23.5, Pi 1.10.0, Persona `f638bc75`, `openai/gpt-6-luna` and
`openai/gpt-6.1-terra`, low effort. Fresh headless sessions, synthetic Italian tasks,
same three tools (`read`, `edit`, native `codemode` in on mode with model APIs off).
No shell, grep, MCP, Mind, worker, project instructions, skill catalog, warm-up, automatic
retry or compaction. All arms could use either method. This isolates a small toolset,
not a comparison with a tuned CLI or a long interactive session.

First we explicitly requested a method with stock Dev. Two seeds per model, alternating
order. Direct calls could be issued together. Each cost includes **all** attempts for
that method and task divided by accepted answers, at the observed model mix.

| Task · direct → script | Accepted | Seconds / accepted | Catalog USD / accepted |
|---|---:|---:|---:|
| Read one value | 4/4 → 4/4 | 4.108 → 4.753 | 0.0013754 → 0.0014056 |
| Change one setting | 4/4 → 4/4 | 5.993 → 8.272 | 0.0015847 → 0.0016240 |
| Combine five files | 4/4 → 4/4 | 6.321 → 5.654 | 0.0018475 → 0.0015900 |
| Count and sum filtered TSV rows | 2/4 → 4/4 | 12.361 → 8.535 | 0.0088386 → 0.0020215 |

Direct cost less in all eight simple pairs. Scripts cost less in all four five-file pairs,
even though both methods took two model calls per task. The TSV comparison changes **where
the arithmetic happens**. Only two of the four scripted runs both gave the right answer
and kept the total returned text under 2,000 characters. The others also returned most of
the input. Calling a script does not ensure a smaller context.

The TSV case illustrates why speed needs a quality check. Direct calls had a lower median
attempt time (5.98 vs 8.46 seconds), but only two answers passed. Across four sequential
attempts per arm, direct took 24.72 seconds for two accepted answers (**12.36 s/accepted**);
scripts took 34.14 seconds for four (**8.53 s/accepted**). Timing here covers the prompt
through its response, not session setup, independent scoring or human correction. It does not
predict how long a retry would take.

Then the user prompt left the method open: 48 attempts across Dev, Data and Minimal,
followed by 24 on new data for Dev and Data with pair order reversed, excluding the
single read (always direct). The guided Dev body was also compressed to fit its existing
budget. The comparison tests each whole prompt, not one sentence in isolation.

| Stock → guided | Accepted | Seconds / accepted | Catalog USD / accepted | Price change: initial / confirmation | Decision |
|---|---:|---:|---:|---:|---|
| Dev | 12/14 → 12/14 | 8.557 → 7.290 | 0.002520 → 0.002412 | −2.8% / −6.8% | Adopt the tested preference |
| Data | 12/14 → 12/14 | 9.759 → 9.849 | 0.002944 → 0.002877 | −5.0% / +1.1% | Keep stock |
| Minimal | 7/8 → 7/8 | 8.063 → 7.636 | 0.002616 → 0.002642 | +1.0% / not run | Keep stock |

Dev invoked a script on 8 → 7 tasks, but performed all required operations through
nested calls on 5 → 6. Terra avoided a script with no nested read before **both** edits,
taking three calls each instead of four. Luna took three either way. On Dev's five-file
task, actual scripted batches rose from one to two of four. Across Dev's choice and
confirmation runs: 37 → 34 requests, 110,135 → 97,694 SDK tokens, $0.0025202 →
$0.0024123 per accepted task (−4.3%). The 14 attempts took 102.685 → 87.476 seconds
(−14.8% per accepted task), **but** median prompt-to-completion time rose from
6.08 to 6.40 seconds. Only 5 of the 12 matched successes cost less. Cache reads as a
share of input fell from 55.8% to 50.7%; no first call recorded a cache hit. The
provider cache was not controlled. This is not a general latency or savings claim.

Across all three phases the two models tied on non-TSV tasks (38/38 each). On the
TSV, Terra passed 14/14 and Luna 2/14. These are repeated fixtures, not independent
problems. This does not rank model intelligence or show that one needs less guidance.
A separate Sol probe stopped on a provider error at its first request, before any
tool call. Usage unknown, no retry or fallback; excluded from the following totals.

[Observations and candidate prompts](../scripts/lib/codemode-study.json): 104 completed
attempts, 92 accepted, 265 model calls, 770,725 SDK tokens and $0.22931227 at catalog
prices, not a bill. The [offline accounting check](../test/unit/codemode-study.test.ts)
checks pairing, totals and prices against the records. It does not rerun inference or
independently grade the original answers or edits.

### Does Dev switch back after repeated scripts?

A separate check primed eight sessions with three scripted codemode calls each, including
a stored helper. A local faux provider supplied those warm-ups. Then Luna or Terra handled
three new requests in order: one lookup, one edit, five files. No method was specified.
Same two Dev bodies, two fresh seeds, opposite order between seeds. Native `grep`, `ls`,
`find` and `code_outline` were also available. Counts exclude the scripted warm-ups.

| Dev | Accepted | Seconds / accepted | Catalog USD / accepted | Simple scripts | Five-file batches | Calls | Tokens |
|---|---:|---:|---:|---:|---:|---:|---:|
| Stock | 12/12 | 6.680 | 0.001021 | 1/8 | 2/4 | 26 | 91,771 |
| Guided | 12/12 | 5.947 | 0.001063 | 0/8 | 2/4 | 27 | 95,773 |

The guided version avoided one wrapper on Luna but took an extra read before one Terra edit.
The timed turns took 80.156 → 71.358 seconds but cost **4.1% more** ($0.012254 → $0.012761).
Both versions already switched back in most cases.
Neither reused the stored helper. This short test did not reproduce a long session dominated
by one tool. Keep the guidance advisory and do not infer savings from fewer scripts.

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

## Operator handoff

**Decision (2026-12-17):** keep [`/handoff`](REFERENCE.md#handoff-to-a-fresh-session)
explicit and reviewed. Pi 1.10.0's [example](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/examples/extensions/handoff.ts)
demonstrates linked replacement with an unsent draft. [Context Mode's design](https://github.com/mksglu/context-mode/blob/a8e3eb4361268077faa012fc8a9ccd7dd789f2d9/docs/architecture/adr/0009-compaction-and-memory.md)
budgets state from a session journal. We use a bounded selection from Pi's own projection
instead of adding another store, continuous hooks or automatic recovery. No comparative
performance claim about either product.

**Selection check.** Move one exception containing a literal ticket id through 16 positions
among 80 user messages, followed by a generic request to resume. On the development fixture
(roughly 520 characters per distractor), recent text plus the last request retained the
exception in 11/16 positions. Reserving earlier user turns and exact focus terms retained
it in 16/16 within the same 32,000-unit ceiling. The regression in
`test/unit/core/handoff.test.ts` also covers a short confirmation after many assistant updates.
This measures inclusion, not understanding. A synonym or an omitted passage can miss
the selection entirely.

**Long-session coverage.** A bare handoff used to ask only for the latest unfinished task in
under 200 words. A long-session operator reported that it lost the reasoning behind earlier
work. We removed both instructions. A synthetic summary with 16 labelled phases followed by
120 request/reply pairs reproduced the selection loss. The previous selector retained 3 phase,
9 request and 10 reply labels (31,992 UTF-16 units). At the same 32,000-unit ceiling the new
selector retained 4, 34 and 37. With the larger budget it retained 16, 120 and 120 respectively
(127,919 units). The test checks timeline coverage, not that every message survived
in full or that a model used each label. More input may cost more. No quality, speed or cost
improvement is inferred without testing continuation on real tasks.

**Transfer check.** `test/integration/interactive-tui.test.ts` uses real Pi terminal dialogs
with a scripted provider. It checks confirmation, one tool-free request, usage on the source,
context edits after compaction, cancellation, an edited unsent draft, a new linked session and
reopening the original. The first full run exposed a single-listener test host losing its
shutdown handler. Handoff cancellation now runs through the existing activation teardown.
An operator report of visible `> ##` in the editor reproduced with a scripted heading. The
plain-text regression checks the actual preview and the separation of notes from the goal.
The copy test drives the native editor with long text and pasted Unicode, substitutes a clipboard
that fails once, and checks retry, edits and cancellation without a second model call. It does
not verify the OS clipboard or a remote terminal's OSC 52 support.
The live diagnostic below predates this wording change; it does not grade the new prompt.

**Separate window (2026-12-17).** Replaced a multi-window prototype with one reviewed
`/handoff` destination. The local TUI regression first reproduced a manually selected model reverting to the startup
default and a restricted persona losing its restrictions when persistence was off. The corrected
handoff keeps the selection and leaves an ordinary new session unchanged. The external test
substitutes the desktop launcher, parses the resulting Pi
arguments and opens another Pi runtime in a different temporary workspace. It checks a draft and
an approved submission, literal edited text, the model pin, the original session and real Exocom
membership without a foreign write claim. This tests neither a physical terminal nor how reliably
a live model interprets a request. Ordinary chat has no added launcher tool.

**Live diagnostic.** Pi 1.10.0, `openai/gpt-6.1-terra`, isolated synthetic Italian
conversation, no tools. The first preflight stopped before dispatch. Once authorized, the
command generated notes from a projected summary, an exception, 70 unrelated user turns and
a revision change. The harness simulated the dialogs and submitted the unchanged draft alone
to a separate model request. The check required the exact revision, sealed copy count and
verification decision. The live test does not qualify the physical terminal.

| Development step | Exact answer | Requests | Tokens | Elapsed (s) | Catalog USD |
|---|---|---:|---:|---:|---:|
| KIT-382, recent matching turns | No | 2 | 7,939 | 17.554 | 0.008571 |
| TULIP, rarer terms first | No | 2 | 8,347 | 13.820 | 0.009143 |
| Inspect another TULIP draft only | Not scored | 1 | 8,072 | 11.083 | 0.001636 |
| TULIP, current goal last, scoped recheck | Yes | 2 | 8,424 | 17.033 | 0.002060 |

In KIT-382, “sulla” selected unrelated messages and the exception was absent from the input.
Ranking matches by how few user messages contain a term restored it in an offline replay.
TULIP added a correction from seven to nine copies. Both facts reached generation but the
first answer failed. A separate draft preserved them; this does not establish what the
failed draft contained. The final prompt separates historical notes from the current goal
and calls for rechecking before changes or verification claims. The response was
`r52|9|RICONTROLLARE`, not a pass inherited from r41. One success in three scored
development attempts, not evidence that the order alone fixed it.

All seven requests used 32,782 tokens, estimated $0.021410 including misses and diagnosis.
The three timed pairs plus the diagnostic request took 59.49 s, excluding setup, human
review and development. The last two generations each read 7,680 cached tokens. No
demonstrated advantage in quality, time or cost over `/compact` or `/new`. The historical
experiment below used a different, task-specific filter.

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
