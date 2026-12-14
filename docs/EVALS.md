# Persona Evals

These checkout-only pilots use small, versioned local investigations. The [paired pilot](#run-the-paired-model-pilot)
compares plain Pi with direct Persona. The recovery pilots compare ways to repeat interrupted work.
They never run as part of normal Pi sessions.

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

This offline experiment (`locker-recovery-v2`) uses two temporary source files, a real Node
child process for each stage and the strategy SDK's `critic-loop` with deterministic workers.
No provider requests. The writer saves two findings and deliberately exits with code 75
before synthesis. The parent changes the red record from R1 to R2. A fresh reader checks
the fixture grants before opening the checkpoint, checks its SHA-256 against the writer's
receipt and compares each finding against the current source, key and fixture version.

A missing, duplicate or mismatched finding needs recomputation. A denied fixture grant stops
the preview instead. A missing or corrupt checkpoint file fails the experiment. These checks
exercise a controlled handoff, not authentication, Pi permissions or crash recovery. The parent
remains alive, and the checkpoint is deleted with the disposable directory.

| Method | Steps after the change | Expected cost in fixture steps |
|---|---|---:|
| Restart | red, blue, synthesis, review | 4 |
| Prefix (reuse only until first changed input) | red, blue, synthesis, review | 4 |
| Selective | red, synthesis, review | 3 |

The report counts analysis, synthesis and review, not the file reads needed to check freshness.
One avoided analysis is **not** a 25% saving in provider costs. This ordering deliberately tests where prefix reuse loses;
if the second input alone changes, the first is reusable under either policy.

A hand-written answer key checks both claims and citations. A separate exact comparison checks the final report. A wrong answer, redundant analysis,
missing review or unexpected call order fails the experiment. Each round tracks open, added,
fixed and reopened defect IDs. The report includes five scripted controls:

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
