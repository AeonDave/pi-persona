# Persona Evals

This checkout-only pilot compares **plain Pi** with **Persona direct** on one small, versioned offline-source investigation. It does not evaluate delegation, tools, memory, web research, or deployment.

## Two-source recovery experiment

```sh
npm run evals -- --recovery
```

This separate offline experiment (`locker-recovery-v1`) uses the real strategy SDK and
`critic-loop` with deterministic workers. It makes no provider requests. It simulates a pause
in memory after reading two frozen records, then changes the first record from R1 to R2.
The preview compares source contents without running workers. The blue source is unchanged.

| Method | Steps after the change | Expected cost in fixture steps |
|---|---|---:|
| Restart | red, blue, synthesis, review | 4 |
| Prefix (reuse only until first changed input) | red, blue, synthesis, review | 4 |
| Selective | red, synthesis, review | 3 |

The report lists calls, not token or time estimates. One avoided source read is **not** a
25% saving in provider costs. This ordering deliberately tests where prefix reuse loses;
if the second input alone changes, the first is reusable under either policy.

A hand-written answer key checks both claims and citations. A wrong answer, redundant read,
missing review or unexpected call order fails the experiment. Two additional controls feed
the same stale draft to the reviewer: the first writer uses the feedback and earns approval
on review two; the other ignores it and exhausts its two rounds with the critique intact.
`rounds` records open, newly added and fixed defect IDs. The expected refusal in `stuck`
is a passing control, not a successful draft.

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
