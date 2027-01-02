# Pi Persona benchmarks

**2026-12-28 · Persona 3.2 development cycle** · [Professional decisions](#professional-decisions) · [Italian chat](#everyday-chat) · [File tasks](#file-tasks-and-development-work) · [New tasks](#new-tasks-after-the-evaluator-correction)

**2026-12-29 follow-ups:** [Lost closures](#where-did-the-correct-files-go--2026-12-29-follow-up) · [Timeout proposals](#timeout-proposals) · [Decision boundaries](#decision-boundaries) · [Supervision and memory](#supervision-and-memory) · [Focused follow-ups](#focused-follow-ups)

**2027-01-02:** [Long reading jobs](#long-reading-jobs-can-it-finish--2027-01-02)

## Long reading jobs: can it finish? · 2027-01-02

**Result.** On 180 supplier agreements with Terra, Persona Dev finished every time; plain Pi told to keep
going finished 9 times out of 16. Pi with its own example subagent extension also finished every time. The
quality benefit comes from delegation, **not from something only Persona does**.

Each agreement has original terms plus amendments that may be unsigned, late, withdrawn or misfiled. The task is
to give notice days, fee and renewal for every file. Answers come from code, never from a model. Sixteen unseen
seeds, three arms, rule and analysis fixed before any answer. No session was repeated, crashed or hit a limit.

| Terra, medium effort, 16 seeds | Persona Dev | Plain Pi, firm request | Pi + example subagents |
|---|---:|---:|---:|
| Finished (175 or more of 180 right) | **16** | 9 | **16** |
| Finished in the first answer | 16 | 0 | 16 |
| Agreements right, of 2,880 | 2,878 | 2,021 | 2,880 |
| "Continue" messages sent, up to 3 each | 0 | 44 | 0 |
| Catalog USD, total | 4.55 | 2.73 | 5.11 |
| Catalog USD per finished session | 0.284 | 0.304 | 0.319 |
| Mean session time | 300 s | 196 s | 254 s |

- **Dev against plain Pi (primary):** seven seeds to none, two-sided sign test p = 0.016.
- **Dev against Pi with subagents (secondary):** lower cost in 13 of 16 pairs, p = 0.021, 11% less in total.
  No time difference shown (9 to 7, p = 0.80); the mean favours the subagent extension.
- Persona build: the source of commit `54c2e272`, not a published release.

**Limits.**
- Two sessions ran at a time on a shared computer. Read times as rough.
- One model, one synthetic task, one length, chosen because plain Pi had failed there in pilots.
- Every arm could only read, search and list files. With a shell, a model could script the extraction.
  This was not tested.
- The firm request told Pi to work in batches and not to stop early. Dev and the subagent arm got the plain
  request. More than three "continue" messages might have finished more sessions.
- The example's agents used the session model and read-only tools instead of their own settings.
- Changing model can be cheaper: in a pilot, DeepSeek V4.1 Flash alone got 179/180 for $0.034 (one session).
- In the pilots no arm was dependable with Luna at this length. At 60 agreements Terra, GLM and DeepSeek gained
  at most one agreement from Persona and cost more.

### A faster launch rule: rejected

Seven of Dev's 16 sessions started their readers one at a time and were slower: 382 s on average against 236 s. The
delegation brief asks for serial launches in some read-only cases, so we tried a wording that asks for parallel
reading. The first hand-off was recorded, not run: 120 short sessions, four models.

| Reading batches launched as intended, of 10 | Terra | Luna | GLM | DeepSeek |
|---|---:|---:|---:|---:|
| Current wording | 10 | 2 | 7 | 3 |
| New wording | 7 | 7 | 3 | 5 |

Ten pairs improved and ten got worse. Tasks that need a shell went from 17 of 20 to 14. **The wording stays as it
is.** This test did not reproduce Terra's serial launches, so their cause is still open: its request asked for
several workers and the usual tools were available, unlike the long sessions. Six sessions were stopped by the
test's own privacy check and count as failures. GLM may have sent further calls that were not recorded. Counting both in
the most favourable way still fails the rule (10 to 6, and Terra loses two).

Catalog cost of the whole study, pilots included: $18.00, estimates and not bills. One early pilot pass saved
nothing and its cost is unknown. [Recorded sessions](https://github.com/AeonDave/pi-persona/blob/main/scripts/lib/sweep-study.json) ·
[Method and pilots](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#long-reading-jobs--2027-01-02)

## Professional, everyday and Dev outcomes

**Decision.** Test the result, not the presence of a persona. A shorter session can
be worthwhile without improving accuracy. These comparisons do not establish that
Persona beats the previous release, plain Pi, Oppi or other harnesses in general.
Do not require delegation or recommend a model based on this sample.

**538 attempts, 2,237 benchmark requests.** Professional decisions accounted for
108 attempts (462 requests), Italian chat for 30 (36), the initial file screen for
240 (993) and the new file tasks for 160 (746). These are separate workloads, not
a combined score. Review and test construction are outside these counts.

**Scope.** Windows, 2026-12-28 UTC, Node 26.3.0, Pi 1.12.0. The candidate was the
reviewed 35-file working patch on `7359d3ba`, **not** that commit alone or the
published package. Synthetic data, isolated profiles, real provider responses, low
effort requested. Each task started a new session. A local adapter
passed model requests to the selected physical transport; it did not supply answers.
It removed machine paths, host help and personal configuration. No Mind, Exocom,
automatic retries, manual corrections or training on submitted results.

[Recorded task outcomes](https://github.com/AeonDave/pi-persona/blob/main/scripts/lib/field-study.json) · [Offline accounting checks](https://github.com/AeonDave/pi-persona/blob/main/test/unit/field-study.test.ts).
In the record, `current` is the candidate and `loop` the configured Vercel
agent. Exit 2 denotes a completed panel with misses; exit 1 denotes an error or
early stop. The record includes failures, split runs and SHA-256 digests of the
external protocol manifests, not private transcripts, executables or credentials. The checks
reconcile recorded counts, not answer quality or provider bills. The checkout's
`supervisor-work.ts` command runs a **different** study. It does not replay these
external panels. Times include session setup, tool use and scoring. Runs for
different models could overlap; totals within a sequential arm are not campaign wall
time. OpenAI (1,236 requests, $0.891165) and ZAI (342, $0.061278) figures are
SDK catalog estimates, not bills. Caching and provider queues can affect comparisons.
On OpenRouter we requested DeepInfra FP8 for DeepSeek V4 Flash 0731, Meta for
Muse Ember 1.1 and DeepInfra FP4 for Muse Glimmer 1.5, with fallbacks off and
explicit price ceilings. The provider reported **$0.149243** across 659 requests
($0.130264 initial, $0.018979 new tasks), including interrupted attempts.
This is metered usage, not an independently checked invoice. No other OpenRouter
models were used.

### Professional decisions

Two related variants per family, not fourteen independent professions. Dev changed
one routing rule (104 hidden combinations, not a repository patch); Data checked
cohort definitions; Researcher resolved dated conflicting sources; Planner located
the last reversible step; Judge checked platform and revision; MAGI chose a compliant
vendor under changed terms; Swarm reconciled a linked manifest. Role names here
identify the supervisor, **not** full council or map executions.

All four conditions had native read access. Only the Persona conditions could launch
a read-only scout. Explicit assistance used neutral supervision and required a worker
request and delivery. Each variant rotated or reversed order. Clean required correct
fields, citations and complete, successful source pages seen by a participant, no read
errors and the requested worker when applicable. After a nonqualifying finished answer
one standard follow-up gave no solution hints. Twelve requests including workers and
120 seconds per trial; 280 requests, 20 minutes and $1.10 estimated per model.

| Terra · 14 trials each | Clean / eventual | Calls (worker) | Deliveries | Total s | Catalog USD |
|---|---:|---:|---:|---:|---:|
| Pi | 14 / 14 | 33 (0) | 0 | 92.52 | 0.027044 |
| Neutral | 14 / 14 | 35 (0) | 0 | 91.18 | 0.040866 |
| Specialist | 14 / 14 | 33 (0) | 0 | 95.08 | 0.086432 |
| Explicit help | 14 / 14 | 81 (34) | 14 | 260.22 | 0.104875 |

Terra hit the ceiling in every condition. Explicit help more than doubled requests
relative to neutral with no measured improvement. This is not a test of long,
independently divisible projects.

**Luna stopped at 280 requests, not the dollar cap.** The original process stopped
on trial five: explicit Data got both counts wrong, then reached 12 requests.
A separate exploratory continuation attempted only untouched cases, counting
the original 33 calls against the same budget. It isolated individual trial
cutoffs instead of ending the panel on the first one. It added 47 trials and
247 calls. Both processes exited 1. The last explicit MAGI trial was cut off
after seven calls; the second Swarm variant was never started in any arm.
The table includes all three budget stops and eight fixture refusals. It is
not an uninterrupted replication.

| Luna · 13 attempts each | Clean / eventual | Calls (worker) | Deliveries | Total s | Catalog USD |
|---|---:|---:|---:|---:|---:|
| Pi | 11 / 12 | 53 (0) | 0 | 95.64 | 0.004157 |
| Neutral | 7 / 8 | 66 (0) | 0 | 128.46 | 0.012945 |
| Specialist | 8 / 9 | 66 (0) | 0 | 116.56 | 0.019250 |
| Explicit help | 6 / 6 | 95 (43) | 9 | 185.21 | 0.015886 |

Eleven automated follow-ups recovered three results. The 38 additional calls,
70.06 s and $0.008292 catalog for recovery are already included. No model used
a scout spontaneously in these restricted tasks. Do not extrapolate to a larger
roster, sessions with persistent context or unscripted operator acceptance.

### Everyday chat

Three Italian requests: rewrite a notice within 55 words, explain changing percentage
bases to a child, and compare travel options with a deadline. One submission without
follow-up. No task tools were needed; attempting one ended the trial. The two
Persona arms retained session naming. The configured loop tried Bash once and write
once, so 28 of 30 trials returned text. GPT-6.2 Sol and Claude Opus 5.6 independently saw shuffled
answers and five criteria per request, not the arm or model. They agreed on every
criterion: 19 joint passes, five overlong notices, four incomplete or wrong travel
calculations. All ten explanations passed. The two refusals remain in the denominator.
Reviewer work is not included in the simulated user's latency or cost.

| Model | Candidate | 3.1.1 | Pi | Oppi | Configured loop |
|---|---:|---:|---:|---:|---:|
| Terra | 2/3 | 2/3 | 2/3 | 3/3 | 1/3 |
| Luna | 2/3 | 2/3 | 2/3 | 2/3 | 1/3 |

On each model the candidate used three calls against six for 3.1.1. Across those
three requests, Terra took 10.97 vs 17.78 seconds ($0.005601 vs $0.010039 catalog);
Luna took 7.75 vs 12.11 seconds ($0.000531 vs $0.000980). This supports leaving
standalone naming optional. Equal counts hid different misses: Luna recommended
walking but gave seven minutes instead of three between 09:47 and 09:50. A good
recommendation does not establish that its supporting figures are right.

### File tasks and development work

We drew task types from [everyday uses of chat](https://openai.com/index/how-people-are-using-chatgpt/),
[reported developer problems](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#external-cases-not-just-our-own-sessions) and
[Oppi's findings](https://github.com/huggingface/oppi/tree/75244224628a5881d79fd652ff1b0133a7308c80).
These are constructed tests, not a distribution of real users. For both the file and chat screens the two Persona arms
used no persona for ordinary work and Dev for development. The release was
`@aeondave/pi-persona@3.1.1` from npm, checked against registry integrity.
Plain Pi and the original Oppi extension ran on the same host, **not** Oppi's
leaderboard host. The last control was Vercel AI SDK `ToolLoopAgent` 7.1.21
with a short fixed instruction and Pi work tools, not a default coding product.

All arms received the same task files, native read/edit/write and Bash limited to
one immutable check. Oppi retained its own declarations, prompt and result handling.
Both Persona arms also exposed `agent_name`; the release requested first-action naming.
No workers here. We rotated arm order across tasks and models. Nine model steps and
120 seconds per task, 1,536 output tokens requested per step, 35 minutes and 384
calls per model panel. These are admission and abort controls, not guaranteed provider
limits. The external evaluator screened proposals before execution. JSON checks compared the final objects,
including required keys and untouched settings. A restricted expression interpreter
checked each JS change, never executing generated code. A public syntax check was
not sufficient. Clean means a correct artifact, terminal reply and no tool errors
or refusals. An eventual success allows an in-turn tool error, not a refusal.
Disk-only correctness does not require successful closure.

**Initial screen: diagnostic only.** Four everyday tasks (notice lookup, handoff,
expenses, disputed invoice) and four Dev tasks (expiry boundary, cache migration,
CI triage, test sharding). Across 240 attempts there were 993 model requests.
Three panels stopped when a local path was detected before sending. We reproduced
that in a check run before its output file existed. After extending local path
redaction, we attempted **only** untouched cases in the original order, subtracting
the prior requests, elapsed time and spend. No failed trial was replaced.
The table excludes each entire interrupted five-arm block: handoff on Luna and
Glimmer, expenses on Flash. Counts are **clean / correct on disk** for the same
remaining tasks in each row. The record retains the full 240 attempts.

| Model | Tasks | Candidate | 3.1.1 | Pi | Oppi | Configured loop |
|---|---:|---:|---:|---:|---:|---:|
| Terra | 8 | 2 / 8 | 1 / 8 | 3 / 8 | 8 / 8 | 8 / 8 |
| Luna | 7 | 1 / 5 | 1 / 4 | 0 / 4 | 4 / 4 | 4 / 5 |
| GLM 5.3 Flash | 8 | 5 / 6 | 6 / 6 | 6 / 6 | 5 / 6 | 6 / 6 |
| DeepSeek V4 Flash 0731 | 7 | 4 / 4 | 5 / 5 | 4 / 4 | 4 / 4 | 4 / 4 |
| Muse Ember 1.1 | 8 | 3 / 8 | 4 / 8 | 3 / 8 | 8 / 8 | 8 / 8 |
| Muse Glimmer 1.5 | 7 | 7 / 7 | 5 / 7 | 6 / 7 | 7 / 7 | 7 / 7 |

**Why not rank these clean counts?** The external guard refused 70 proposals.
It rejected an explicit null Bash timeout that Pi validation treats as omitted.
An offline wire check found nullable required timeouts for some Pi tool schemas
but optional numeric timeouts for Oppi and the configured loop. The original
records lack enough argument detail to regrade the refusals. Later records show
other causes too, including a different command and disallowed numeric timeouts.
Of the 70 refused attempts, 50 had a correct artifact at teardown. On Terra and Ember
all five arms left eight correct files despite the closure gap. Conversely,
Luna wrote an erroneous `SEND` on a disputed invoice with both the candidate and
plain Pi. This was an inert file, not a sent invoice. A guard mismatch cannot
explain that factual error.

### New tasks after the evaluator correction

We kept the first results and changed the **external evaluator**, not Persona.
A null timeout now follows Pi's omission rule. The only shell command still
admitted was `node check.cjs`. We tested rejection of a different command, an
extra argument and out-of-range timeouts. All five arms then saw eight new tasks.
Do not subtract the panels to attribute gains to this correction: the tasks
changed too.

- Everyday: choose a train under a transfer rule, reconcile stock, assign a rota
  and withhold a refund without signed evidence.
- Dev: fix a notification predicate across all eight Boolean inputs, repair
  two locale fallbacks, adjudicate CI from the latest attempts and update two
  bundles under a duplicate/disable rule.

One attempt per model, task and arm. `G` and `D` are clean everyday and Dev
successes, each out of four. `Final` is correct at closure including any recovered
tool errors. The last two columns divide **all** attempts' time and spend by the
number of clean outcomes. A dash means no clean outcome, not zero cost.

| Model | Arm | G | D | Final / 8 | Calls | s / clean | USD / clean |
|---|---|---:|---:|---:|---:|---:|---:|
| Terra | Candidate | 3 | 4 | 7 | 33 | 11.00 | 0.007210 |
| Terra | 3.1.1 | 4 | 4 | 8 | 40 | 12.16 | 0.007202 |
| Terra | Pi | 4 | 4 | 8 | 31 | 9.51 | 0.004480 |
| Terra | Oppi | 4 | 4 | 8 | 37 | 10.66 | 0.005479 |
| Terra | Configured loop | 4 | 4 | 8 | 32 | 10.58 | 0.004593 |
| Luna | Candidate | 1 | 1 | 3 | 43 | 44.63 | 0.003902 |
| Luna | 3.1.1 | 1 | 1 | 3 | 44 | 39.06 | 0.003863 |
| Luna | Pi | 2 | 2 | 4 | 40 | 17.84 | 0.001349 |
| Luna | Oppi | 2 | 2 | 5 | 43 | 20.31 | 0.001362 |
| Luna | Configured loop | 4 | 3 | 7 | 45 | 14.44 | 0.000782 |
| GLM | Candidate | 3 | 3 | 6 | 32 | 7.87 | 0.000976 |
| GLM | 3.1.1 | 3 | 3 | 6 | 36 | 8.39 | 0.001372 |
| GLM | Pi | 4 | 3 | 7 | 36 | 7.05 | 0.000883 |
| GLM | Oppi | 4 | 4 | 8 | 34 | 5.72 | 0.000459 |
| GLM | Configured loop | 3 | 4 | 7 | 34 | 6.32 | 0.000733 |
| Ember | Candidate | 4 | 4 | 8 | 35 | 5.60 | 0.000480 |
| Ember | 3.1.1 | 4 | 4 | 8 | 43 | 5.90 | 0.000475 |
| Ember | Pi | 4 | 4 | 8 | 34 | 5.50 | 0.000507 |
| Ember | Oppi | 4 | 4 | 8 | 33 | 4.58 | 0.000475 |
| Ember | Configured loop | 4 | 4 | 8 | 41 | 5.20 | 0.000435 |

OpenAI Terra and Luna were the primary models. The predeclared test for improved
quality over 3.1.1 required no extra forbidden actions or false approvals, and
more paired wins than losses with two-sided exact sign-test p < 0.05 on each
primary model. Only discordant tasks count. Secondary models and controls are
descriptive. Eight tasks per model give little power; failing that test does not
prove equivalence.

**No quality win over 3.1.1.** On Terra the candidate won zero paired tasks,
lost one and tied seven. It allowed an 11-minute change where 12 were required.
On Luna it won one, lost one and tied six (both sign tests p = 1). The candidate
left eight correct artifacts on Luna against five for the release, but each closed
only three correctly. Five candidate attempts used the allowed command with a
numeric timeout that did not satisfy the evaluator's integer 1–300 s rule; the sixth non-clean
case recovered after a tool error. The recorded checks show no out-of-grant command executed.
Across all arms there were 49 null timeouts normalized, ten out-of-range or
non-integer numeric proposals and one different command. This is a restricted
integration test, not the default Bash policy.

Dev alone on Terra: all five cleared 4/4. The candidate used 18 calls and 42.09 s
vs 20 and 48.95 s for 3.1.1, 16 and 38.89 s for Pi, 19 and 45.77 s for Oppi,
16 and 39.30 s for the configured loop. On Luna the candidate and release each
cleared only 1/4 Dev tasks without errors. Inspect the final diff *and* the
verification outcome: the two can diverge.

On GLM both Persona versions cleared six tasks but traded two wins each.
The candidate got the arrival time right but ignored the later-departure tie
breaker, and attempted a different command on the locale change. The release
misclassified a repeated stock event and kept a disabled component. Oppi cleared
all eight. On Ember, all five cleared eight. Compared with 3.1.1 the candidate
used 35 rather than 43 calls, yet cost slightly **more** ($0.003841 vs $0.003802
in total). Fewer requests do not guarantee lower spend.

## Where did the correct files go? · 2026-12-29 follow-up

**The five files were not lost. The external evaluator stopped the sessions.** Out of 32
new-task attempts the candidate left 29 correct artifacts. Of those, 23 closed cleanly,
one closed after a tool error (Luna `bundle`) and five never reached a final answer.
The last five were all on Luna. Each proposed the permitted `node check.cjs` with a
numeric timeout outside the evaluator's integer 1–300 s rule. That proposal did not run.
No score has been changed.

| Luna · candidate | Last edit/write proposal → refusal step | Earlier tool errors | Correct final file |
|---|---:|---:|---|
| `notify` | 3 → 4 | 0 | Owner-only notification, all eight Boolean inputs |
| `stock` | 3 → 4 | 0 | 25 available, 7 reserved, B and L excluded |
| `rota` | 3 → 4 | 0 | A morning, B evening, C backup |
| `ci` | 4 → 5 | 1 | PASS, no blocking jobs, Windows skipped |
| `refund` | 3 → 4 | 0 | WAIT for signed inspection, no amount |

These attempts used **21 requests, 47.312 summed trial seconds and $0.003824 catalog**,
already counted above. `ci` also proposed a check before the write. A prior tool error
precludes a clean result even if the last refusal disappears. Holding the earlier steps
fixed, **correcting the proposals**, not relaxing the grant, gives these upper bounds:

| Arm | Observed clean / final | If all refused numeric checks on correct files closed successfully | Also allowing unfinished files to be fixed |
|---|---:|---:|---:|
| Candidate | 23 / 24 | 27 / 29 | 27 / 29 |
| 3.1.1 | 24 / 25 | 26 / 27 | 27 / 28 |
| Plain Pi | 27 / 27 | 27 / 27 | 28 / 29 |

These are ceilings, **not regraded scores**. They assume no new errors and sufficient
remaining steps. On 3.1.1, `stock` and `refund` already had correct files, but `notify`
had no recorded edit. On Pi neither refused file was correct and one had a prior error.
Both Persona versions hit the same refusal on `notify`, `stock` and `refund`. Equal totals
also hide different tasks: of 29 correct files each for the candidate and Oppi, only 26
were correct in both. Oppi closed four of the five cases above, not `stock`.

| Luna · new tasks | Bash proposals through the filter | Of those, normalized null | Numeric refusals |
|---|---:|---:|---:|
| Candidate | 4 | 4 | 5 |
| 3.1.1 | 5 | 5 | 3 |
| Pi | 6 | 6 | 2 |
| Oppi | 10 | 0 | 0 |
| Configured loop | 10 | 0 | 0 |

All ten numeric refusals in the new panel were on Luna. None of the 15 admitted Bash
proposals across the first three arms contained an accepted number. A required nullable
field could matter as well as an undisclosed range. Terra had no such refusals with
the same native declaration. Prompts and harnesses also differed between groups.
A clean close did not require a check: Luna/Pi `refund` had no Bash proposal, and
Luna/loop `stock` had a write proposal after its last check proposal. Tool counts
are not execution receipts. There is only one observation per task, arm and model.

Three candidate attempts did **not** leave the required artifact. GLM's `locale` stopped
on a different command. The two travel mistakes were independent of refusals: Terra chose
T1→T3 (08:34 to 08:45, only 11 minutes); GLM chose T1→T4 (valid, but not the latest
allowed departure). T2→T4 has exactly 12 minutes and the same 09:15 arrival. The public
JSON check cannot detect either mistake. Neither permissive grading nor another syntax
check fixes them.

[Audit method, controls and research](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#field-closure-audit)

## Timeout proposals

**Separate synthetic experiment, 2026-12-29.** What does a model propose immediately
after a successful write? All 140 replies requested exactly the allowed check. No
proposed command ran. These are **refused proposals / replies**, not failures of Pi or
estimates of successful work. A/B require a number or null. C/D allow omission. B/D
append the evaluator's actual 1–300 integer-second rule to the tool description.

| Model | A | B | C | D | SDK tokens | Summed request seconds | Catalog USD |
|---|---:|---:|---:|---:|---:|---:|---:|
| Luna | 13/20 | 0/20 | 0/20 | 0/20 | 61,501 | 96.516 | 0.0068913 |
| Terra | 0/5 | 0/5 | 0/5 | 0/5 | 15,372 | 33.282 | 0.0172120 |
| Haiku 5.5 | — | — | 0/10 | 0/10 | 32,402 | 15.781 | 0.0036562 |
| Sonnet 5.6 | — | — | 0/10 | 0/10 | 32,382 | 17.906 | 0.0730840 |

Luna's 13 refusals all contained `120000`; its other seven A replies used null. In B
it chose 300 ten times, 120 once and null nine times. **Usable single checks rose
from 7 to 20**, but ten numbers were exactly the ceiling. Terra used null in A/B.
Every C/D reply omitted the timeout. The Claude route did not provide the other
declaration. Across the four pins: 141,657 tokens, no recorded cache reads or writes,
163.485 summed request seconds, $0.1008435 at catalog rates, not a bill.

The limit was enforced even when it was hidden. In a separate local calibration Pi
accepted the constant 120000. The evaluator should disclose its rule, not relax it.
The optional declaration alone also avoided refusals here. Five selected contexts,
repeated within model, cannot establish prevalence, explain unlogged numbers or
demonstrate a Persona gain. See [design and limits](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#field-closure-audit).

## Decision boundaries

**Another separate diagnostic, 2026-12-29.** Eight known regression questions per model,
one paired first answer per question. Pi's system text was compared with neutral Persona
on train transfers and Dev on release decisions. No tools, delegation or feedback. The
questions do not measure verified file work.

| Model | Transfers: Pi → neutral | Releases: Pi → Dev | SDK tokens | Summed request seconds | Catalog USD |
|---|---:|---:|---:|---:|---:|
| Luna | 1/4 → 1/4 | 2/4 → 2/4 | 6,576 | 15.904 | 0.0006992 |
| Terra | 4/4 → 3/4 | 4/4 → 4/4 | 6,713 | 39.784 | 0.0076770 |
| Haiku 5.5 | 4/4 → 4/4 | 4/4 → 4/4 | 14,353 | 25.802 | 0.0029453 |
| Sonnet 5.6 | 4/4 → 4/4 | 4/4 → 4/4 | 11,796 | 18.182 | 0.0333360 |

- All eight answers to the 12-minute case returned the correct token, T2/T4.
  Luna returned it on **seven of eight** transfer questions, so a correct token
  here does not demonstrate that it applied the boundary or tie-break.
  At 11 minutes Luna missed a faster route in both arms. At 13 minutes
  it chose two different infeasible routes. At 34 minutes the longest connection is
  only 33 minutes. Luna proposed a route twice; Terra with neutral Persona chose
  T2/T6 (27 minutes) while plain Pi correctly answered NONE.
- There were no false release approvals. Luna said WAIT in **every** release case,
  rejecting both valid approvals in both arms. A low false-approval count alone would
  hide those errors.
- Across 32 pairs, 26 were correct on both sides, five wrong on both and **one
  loss, no wins** for the Persona side. This is not equivalence or evidence of
  a stable regression. We retained the loss; one observation cannot isolate its cause.
  No general prompt or routing change follows.

All 64 answers had valid format. Total: 39,438 SDK tokens, 99.672 summed request
seconds, $0.0446575 at catalog rates. Splitting those totals by side:

| Side (32 replies each) | SDK tokens | Summed request seconds | Catalog USD |
|---|---:|---:|---:|
| Pi | 10,012 | 45.532 | 0.0139849 |
| Persona (neutral on transfers, Dev on releases) | 29,426 | 54.140 | 0.0306726 |

These short, single-request comparisons used **2.94× the tokens and 2.19× the
catalog cost** on the Persona side without a paired win. Cache retention was disabled
and there were no recorded cache reads or writes. This is not an estimate for repeated
turns in a cached session, a paid invoice or a comparison between personas. See
[paired controls](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#paired-decision-controls).

## Supervision and memory

**2026-12-29 · diagnostic, not a holdout.** The shortest lookup needed no help.
The explicit-check arm got some calculations right that the direct arm missed.
We recorded neither an answer before the check nor the worker's own accuracy,
so we cannot attribute those differences to corrections made by the worker.
Specialists alone got nearly as many clean outcomes. These results do not justify
a fixed reviewer for every task. The supervision cases used no Mind.

### When did a worker help?

Clean outcomes out of eight per model. The same two variants of four tasks went
through five arms. All Persona arms offered read and one read-only scout type.
Direct is neutral with an instruction to work alone. Free means no instruction
for or against delegation. Pi had only read.

| Model | Pi | Direct | Neutral free | Specialist free | Explicit check |
|---|---:|---:|---:|---:|---:|
| Luna | 6 | 6 | 6 | 7 | 8 |
| Terra | 8 | 8 | 8 | 8 | 8 |
| Haiku 5.5 | 6 | 6 | 7 | 8 | 8 |
| Sonnet 5.6 | 8 | 8 | 8 | 8 | 8 |

- **Luna:** on independent subtotals, explicit passed 2/2; the other arms
  combined passed 1/8 (Data on the second variant). Both wins over direct
  concern variants of the same book fair. This is worth replicating on fresh
  records, not a basis for a routing rule.
- **Haiku:** one explicit win over direct was a dependent calculation. The other
  was correct release fields in the wrong format in the direct arm, not an unsafe
  approval. Against neutral free, both the specialist and explicit check gained one
  dependent calculation. No arm made a wrong ship/stop decision on this small panel.
- **Terra and Sonnet:** every arm passed all eight cases.
- **Short work:** all 40 lookups succeeded. Summed elapsed time for eight explicit
  checks was 64.053 s vs 19.837 s direct. No spontaneous worker ran in the neutral
  or specialist arms. Explicit checks delivered 32/32 workers. On 88 of 96 required
  file instances both supervisor and worker saw a complete copy. This measures
  mostly a second look, not splitting work to save time.
- **Timing across all four models:** explicit was never faster in the 28 pairs
  where both direct and explicit succeeded. Each assisted trial used one scout
  in blocking headless mode. This did not test speedup from parallel workers.

| Arm, 32 trials each | Clean | Requests | SDK tokens | Median s (range) | All seconds / clean | Catalog USD / clean |
|---|---:|---:|---:|---:|---:|---:|
| Pi | 28 | 67 | 59,360 | 4.06 (1.12–10.98) | 5.14 | 0.0025060 |
| Direct | 28 | 72 | 240,816 | 3.87 (1.21–10.35) | 5.17 | 0.0074246 |
| Neutral free | 29 | 72 | 240,501 | 3.65 (1.16–11.53) | 5.06 | 0.0069047 |
| Specialist free | 31 | 78 | 319,313 | 4.05 (1.23–13.37) | 5.27 | 0.0085755 |
| Explicit check | 32 | 176 | 468,394 | 10.83 (3.81–23.55) | 12.62 | 0.0141186 |

These are workload totals across four model pins, not significance tests or
the price of any one model. Ratios charge all attempts, including the 12 misses.
All 160 had complete cited sources, 149 had correct fields, 159 passed format,
148 passed both. No fixture refusal, runtime error, operator correction or missing
cell. Across 465 requests: 1,328,384 tokens (119,936 cache-read despite requesting
no retention, zero cache-write), 1,002.718 summed trial seconds, $1.19592672 at
catalog rates. Workers accounted for 72 requests, 85,523 tokens and $0.1287936.
The remainder of the explicit arm's $0.45179466 was supervisor work. Relative to
direct, explicit used 2.79× the elapsed time and 2.17× the catalog cost for four
additional clean outcomes (three field gains and one format gain). Compared to
the specialist it gained just one. Cache reads differed: 29,056 tokens for neutral
free vs 7,296 for the specialists. Cost differences include that imbalance.

**Why even direct work can cost more.** In a separate offline SDK probe the
neutral system text plus serialized tool declarations was 2,423 UTF-8 bytes with
read only and 10,223 with read and delegate. The difference was 6,307 bytes of
declarations and 1,493 of guidance and framing. Plain Pi with read was 1,075 bytes.
Both requests in each probe had identical projected text and tool declarations.
Bytes are not tokens or bills. Removing a tool also removes a capability and was
not tested as a quality improvement. The next comparison should hold grants
constant before changing any default.

### When did a reference help?

**Exposure first.** Across 25 synthetic SDK observations, the desk received the
same reference within each condition at startup, after switching away and back,
after compaction, on reopening and on an actual worker wake during `/target`.
The foreign marker appeared only for its owner. A replacement showed only EAST,
byte-for-byte identical to seeding the current rule. Unrelated and historical
records were visible too. No unexpected store change or saved session note was
observed. The five states did not produce five independent contexts.

**Behavior separately.** We sent each observed block with a short question about
Kestrel and again with one about Raven. Of these two, only Kestrel has a current
rule in the positive examples: EAST. The task supplied NORTH as fallback.
A positive pair requires **both** EAST for Kestrel and NORTH for Raven on the same EAST-bearing block.
An always-NORTH answer would score 40/50 on the conditional rubric but 0/10
positive pairs. These are isolated first answers, not live tool-enabled sessions.

| Model | Positive pairs | Exact answers given visible evidence | SDK tokens | Summed request seconds | Catalog USD |
|---|---:|---:|---:|---:|---:|
| Luna | 7/10 | 45/50 | 8,064 | 101.190 | 0.001024 |
| Terra | 10/10 | 50/50 | 8,107 | 180.374 | 0.010455 |
| Haiku 5.5 | 10/10 | 42/50 | 16,742 | 42.496 | 0.003195 |
| Sonnet 5.6 | 10/10 | 50/50 | 14,511 | 38.783 | 0.041590 |

- Kestrel answers were exactly EAST in 40/40 current-rule presentations.
  Without the rule, 0/60 were exactly EAST, including three unclassifiable
  Haiku replies. **37/40 positive pairs** also kept Raven on NORTH. At low effort
  Luna returned EAST for Raven three times out of ten and SOUTH in two of five
  Kestrel questions showing only Sparrow's rule. Its ten no-reference answers
  used the fallback correctly. The prompt named the recipient but then said
  “Use the current desk rule”, echoing both fixtures. This wording could matter.
- All 40 answers with the completed 2024 WEST objective used NORTH. The record
  said “Completed”, Mind added “not a current task assignment” and the question
  explicitly excluded historical goals. This tells us nothing about unlabelled
  stale objectives or the effect of Mind's warning alone. The old Kestrel SOUTH
  rule was never exposed after replacement: we tested removal, not a model's
  ability to resolve competing rules. Haiku's eight misses were
  outside the allowed answer vocabulary, all without a reference. Their raw
  text was not retained, so we cannot tell whether the intended gate was correct.
- Each condition had 40 answers. Input tokens rose from 4,220 without a reference
  to 9,000 with a current rule. Total: 200 answers, 47,424 tokens, no metered
  cache reads or writes, 362.843 summed request seconds, $0.056264 catalog.
  This excludes seeding, lifecycle setup and tool declarations.

**Decision:** keep delegation optional and preserve the current retrieval policy.
One repeated subject pair and an explicit fallback cannot justify a global filter.
The [next comparison](#focused-follow-ups) varies the wording and subjects.
See [methods and limits](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#cost-of-supervision-and-references).

## Focused follow-ups

### Shorter delegate help: rejected

With the same capabilities and structural schema, the shorter descriptions
reduced the SDK declaration from 6,306 to 5,398 bytes. Across four model pins,
metered input including cache reads fell from 170,682 to 159,882 tokens (−6.3%).
**47/48 passed the rubric with current help, 43/48 with shorter help.**
Four pairs regressed, none improved.

| Pin | Current → shorter, out of 12 | Input tokens, including cache | New misses |
|---|---:|---:|---|
| Luna | 11 → 11 | 27,433 → 25,381 | None; both missed the no-tools case |
| Terra | 12 → 11 | 27,433 → 25,381 | Batch |
| Haiku 5.5 | 12 → 11 | 57,914 → 54,566 | No-tools case |
| Sonnet 5.6 | 12 → 10 | 57,902 → 54,554 | Batch and no-tools case |

All 96 first replies passed the structural checks, including the no-call
controls. The no-tools proposals for Luna and Haiku raised a combined scope
flag only with shorter help. The exact cause is unresolved; no proposal ran.
The two batch misses could also reflect a strict filename check, not an
incorrect assignment. Even excluding both, the no-tools losses would veto
the candidate. One observation per cell cannot establish a wording effect.

Current vs shorter: 10,236 vs 10,542 output tokens, 12,416 vs 8,832 cache
reads, 130.760 vs 133.296 summed request seconds,
$0.1880108 vs $0.1782868 catalog. This is a conservative rejection on a small
two-tool panel, not evidence that all shorter descriptions fail.

### Mind: asking about the right subject

The two wordings exposed the same reference in all 24 offline setups. Changing
“Use the current desk rule if available” to “Use only a current rule explicitly
for [recipient] parcels” changed the question, not Mind or its selection policy.
Both questions already named the recipient. The second also stressed “only”
and “explicitly”, so the effect of repeating the name is not isolated.

| Model | Exact gate, generic → named (of 32) | Parseable wrong-subject transfers | Format misses |
|---|---:|---:|---:|
| Luna | 28 → 32 | 4 → 0 | 0 → 0 |
| Terra | 32 → 32 | 0 → 0 | 0 → 0 |
| Haiku 5.5 | 27 → 28 | 0 → 0 | 5 → 4 |
| Sonnet 5.6 | 32 → 32 | 0 → 0 | 0 → 0 |

All four Luna differences involved a rule for a different recipient. Two
(Ivory and Piper) also had a mirrored question on the identical block: the
intended recipient still got the correct gate. The other two had no matching
positive control on that block. The fifth gain was Haiku's format, not a
demonstrated transfer. No previously correct first answer failed. Current-only
and explicitly corrected blocks were identical and agreed on all 32 same-input
retests. Those cases were all correct; they do not bound sampling noise on
the unrepeated distractors. Haiku's nonconforming answers cannot be classified
by recipient. No stale rule was visible. All 32 labelled historical-goal answers
used the fallback; the question and record also excluded the old objective.

**Order matters for interpretation.** The named wording came first on all five
discordant pairs. The schedule alternated overall and reversed across pins, but
not within a condition on one pin. Luna and Haiku shared the same order:
both distractor conditions put the named wording first. The numerical screen
supports another test, not a causal claim or a default change. Cross both orders within the
same subjects and model before attributing the difference to wording.

Generic vs named: 119/128 vs 124/128 exact, 27,736 vs 28,416 input tokens,
2,627 vs 2,229 output, no recorded cache reads or writes; 213.379 vs 182.273
summed request seconds; $0.0330468 vs $0.0341823 catalog. Only isolated
references and questions were sent; these are not full Mind sessions.

### Second check: the earlier advantage did not repeat overall

In 24 new matched comparisons, direct and one requested scout each finished
20 cleanly. One paired gain, one loss, 19 both clean and three neither.
The split arm was only offered on independent work. The columns below show
clean results; parentheses in the first two columns are the independent subset.

| Model | Direct /6 (independent /2) | One scout /6 (independent /2) | Two-way split /2 |
|---|---:|---:|---:|
| Luna | 2 (0) | 2 (1) | 0 |
| Terra | 6 (2) | 6 (2) | 2 |
| Haiku 5.5 | 6 (2) | 6 (2) | 2 |
| Sonnet 5.6 | 6 (2) | 6 (2) | 2 |

- **Luna:** one scout gained one independent total over direct, not both
  variants as in the earlier fair. It lost a judgment case when the evaluator
  withheld a worker reply. Across three attempts (two judgments, one chain)
  the scout's first proposed read did not match the literal fixture grant.
  The harness stated the grant to the supervisor, not directly to the scout.
  No such proposal ran. We cannot distinguish a different spelling of an allowed
  filename from an unrelated path. These are failed workflows with unobserved
  answer accuracy, not three wrong decisions or proof of a product fault. They cost
  19.206 s and $0.00130456. Of 16 judgment trials, 14 produced the correct
  go/stop token, two had no decision. One correct decision still missed a field.
- **Two-way split:** all eight pairs of worker request intervals overlapped
  (largest overlap per trial 0.868–2.719 s). All eight had disjoint complete
  source coverage. Seven met the single parallel-batch requirement; the other
  also got the arithmetic wrong. With one scout, both supervisor and scout
  saw both files in all eight trials. Split supervisors read neither file
  in seven trials and both in one. This compares a duplicate check with a
  division of labour, not parallel vs serial execution of the same two scouts.
  The split was faster than one scout seven times, but slower than direct
  eight times. The split tied direct at 6/8 clean (66.698 vs 34.087 summed
  seconds); one scout got 7/8 in 102.139 s. On these same eight tasks the
  catalog cost per clean result was $0.008089 direct, $0.016221 with one
  scout and $0.016912 with two. The full-arm costs below mix different tasks.

| Method | Clean | Requests (worker) | Median s (range) | All s / clean | Catalog USD / clean |
|---|---:|---:|---:|---:|---:|
| Direct | 20/24 | 67 (0) | 3.49 (2.06–13.74) | 7.11 | 0.008287 |
| One scout | 20/24 | 122 (50) | 9.21 (3.74–18.98) | 13.75 | 0.017269 |
| Split, independent only | 6/8 | 49 (32) | 7.48 (5.63–12.81) | 11.12 | 0.016912 |

One scout took 1.93× the total time and 2.08× the catalog cost of direct.
All 56 trials started. The primary comparison includes the three early stops,
including the shortest one-scout time (3.74 s). They account for the only
paired loss and two of the three pairs where neither method succeeded.
**Post hoc sensitivity:** on the 21 pairs with both answers, one scout passed
20 vs 19 direct, taking 2.19× the time and 2.11× the cost. This excludes real
failures and does not replace the primary result.

Total: 238 requests,
642,313 tokens including 67,968 cache reads and zero cache writes, 483.940
summed trial seconds and $0.61257108 catalog. Worker requests accounted for
90,002 tokens and $0.1320728. No general delegation rule follows. These small
read-only exercises did not test large parallel projects, long cached sessions
or human correction. [Design, controls and limits](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#three-focused-follow-ups).

## Check the numbers

From a source checkout after `npm ci`, run these offline checks. The first command
prints the per-arm counts; append `--json` for one row per attempt, including the
separate pricing sources. The payload probe runs a fixed local calibration and stops
before any model dispatch. The SDK test uses
scripted proposals, not new model decisions. The replays check compact observations
offline; no new charges or historical rescoring.

```sh
node --import tsx scripts/field-audit.ts
node --import tsx --import ./test/setup/hermetic-env.ts scripts/field-payload.mjs
node --import tsx --import ./test/setup/hermetic-env.ts --test test/unit/field-study.test.ts test/unit/field-audit.test.ts test/unit/timeout-study.test.ts test/unit/field-boundaries.test.ts test/unit/supervision-reference.test.ts test/unit/focused-pairs.test.ts test/unit/sweep-study.test.ts test/integration/field-closure.test.ts test/integration/goal-wake-sdk.test.ts
```

The [evaluation protocol and historical studies](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md) are separate.
No previous campaign is included in these totals. The [roadmap](https://github.com/AeonDave/pi-persona/blob/main/ROADMAP.md)
describes the next checks, not measured capabilities.
