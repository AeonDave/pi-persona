# Pi Persona benchmarks

**2026-12-28 · Persona 3.2 development cycle** · [Professional decisions](#professional-decisions) · [Italian chat](#everyday-chat) · [File tasks](#file-tasks-and-development-work) · [New tasks](#new-tasks-after-the-evaluator-correction)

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
Of the 70 refusals, 50 came after a correct artifact was already on disk. On Terra and Ember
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

## Check the numbers

From a source checkout after `npm ci`, run this offline check:

```sh
node --import tsx --import ./test/setup/hermetic-env.ts --test test/unit/field-study.test.ts
```

The [evaluation protocol and historical studies](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md) are separate.
No previous campaign is included in these totals. The [roadmap](https://github.com/AeonDave/pi-persona/blob/main/ROADMAP.md)
describes the next checks, not measured capabilities.
