# Strategies — the orchestration layer

See [`docs/README.md`](./README.md) for the canonical doc map.

How a roster of sub-agents is coordinated. A **strategy** is a small TypeScript file composing the
**Strategy SDK**; a **persona** decides whether and how one runs. This document is the contributor's
deep dive: the SDK contract, every built-in's mechanism and params, the bias-guard invariants you
must not break, the param schema, and how personas select options. For the user-facing catalog and
copy-paste recipes see [`REFERENCE.md`](./REFERENCE.md); for the system design see
[ARCHITECTURE.md](ARCHITECTURE.md).

## The Strategy SDK

A strategy is `{ name, params?, when?, roster?, required?, run(input, sdk) }` (`src/orchestration/sdk.ts`). `run` receives the
task/roster/params and a constrained `sdk`; it returns one `AgentResult`. The engine is injected, so
a strategy is backend-agnostic and unit-testable against a stub engine.

| Primitive | Contract |
|---|---|
| `sdk.agent(spec, { reserveChildren? }?)` | Run ONE sub-agent → `AgentResult`. `spec`: `{ agent, task, name?, model?, tools?, skills?, role?, outputContract?, isolation?, mcp?, timeoutMs?, peers? }`. Optional `reserveChildren` protects mandatory later legs from spending their slots on recovery. |
| `sdk.parallel(thunks, {concurrency?})` | Run many at once, capped at `limits.maxConcurrency`. The basis of every fan-out (`parallel(items.map(…))`). |
| `sdk.reduce.aggregate(results)` | Concatenate N results into one (fan-out's merge). |
| `sdk.reduce.vote(candidates, opts)` | Tally the candidates' OWN votes → a `ReducerResult` (`voting.ts`). |
| `sdk.reduce.judge(candidates, order?)` | Anonymise + reorder N candidates into a ballot for an impartial judge; `pick(label)` maps the verdict back. |
| `sdk.roster.team(name)` | The members of a named team (bare names or inline `{ agent, role, model, skills }` specs). |
| `sdk.signal` · `sdk.limits` · `sdk.remaining` · `sdk.log` | Cooperative abort · the declared ceilings · the live headroom of the run's shared budget (`{ children, tokens }`; tokens is `Infinity` without a budget — plan optional work from this, not from `limits`) · a progress line. |
| series & loops | Plain `await` / `for` — a strategy is TypeScript, so `pipeline` and `critic-loop` are just native control flow. |

Run limits (`RUN_LIMITS`) are enforced inside `makeSDK` regardless of how a strategy calls `agent()`:
`maxChildren`, `maxConcurrency`, `budgetTokens`, `timeoutMs` (idle window, per leg). Model recovery attempts
consume child slots and usage too; they are not free legs hidden outside these limits. Nesting depth is not a
numeric knob on this list — it is structurally 1: a spawned child's whole pi-persona extension
disables itself under `PI_PERSONA_DISABLE=1`, so it has no `delegate`/`council`/`orchestrate`/`flow`
tool to call however a strategy or persona tries to nest it (the in-process engine additionally
excludes those tools from the child session directly, as a second line of defense). On top of the
idle window, every agent can also carry an **opt-in hard wall-clock cap** (`PI_PERSONA_AGENT_MAX_MS`,
OFF by default = unlimited) — a lifetime ceiling that, when armed, settles a busy-but-non-converging
worker the idle window never catches. Without that cap, an actively streaming child may continue
indefinitely; the idle watchdog catches silence. Safety comes from these runtime limits plus the
structural depth-1 guarantee, not from sandboxing the strategy (see the I2 invariant in
[ARCHITECTURE.md](ARCHITECTURE.md)).

Optional main-model recovery leaves admission room for queued logical legs and parallel thunks.
`agent(spec, { reserveChildren })` additionally reserves slots for a mandatory later phase;
`judge`, `compete`, and `synthesize` protect their final arbiter/merge this way. `map` reserves the
worker/verifier waves at splitting and the remaining verifier wave during workers; `pipeline`,
`critic-loop`, and `council-rounds` reserve their remaining required steps/rounds. Recovery must not
spend the slots a usable partial panel still needs.

Who owns which limit: a `council` TOOL run takes ONE slot of the delegate launch pool
(`maxConcurrency`, see [ARCHITECTURE.md](ARCHITECTURE.md#supervision--the-waiting-model)) for its whole life, and
the SDK's semaphore below gates only the legs INSIDE it, so a strategy's members never contend with delegate
legs for pool slots. Interactive sessions launch the run in the background (a receipt, then ONE completion
follow-up); headless sessions join it inline. A strategy needs nothing to opt in. The limits bound ONE tool
run: one council, `/orchestrate` or mandated run (`createRunBudget`, `run-budget.ts`). `timeoutMs` stays a
per-leg idle window. A `council` that a [flow](REFERENCE.md#flows) script calls is the same tool run with
the same limits; the script waits for its ruling.

Every `agent()` call of one run shares the budget's concurrency semaphore, including direct
`Promise.all` calls and overlapping `parallel()` batches. A requested batch concurrency may lower
the ceiling, never raise it. Cancellation removes queued legs before they reach an engine.
`budgetTokens` checks the input and output tokens of completed legs, including usage Pi reports
for model calls inside tools. Queued work rechecks it when a slot opens. Already-running legs may
exceed it. A limit never throws and never cancels. When the next leg asks for a slot past
`maxChildren` or the token budget, that leg alone resolves as a failed result with `failureKind: "limit"`
and `not run: the run's maxChildren limit (N) is spent` or `… token budget (N) is spent (S tokens used)`; the
engine is not called, no child is used, its row settles as failed, and it is never retried. Legs already
running finish and their results are kept.

An exception that ends the entire strategy also signals cancellation to its running legs.
The caller receives the original error immediately. An ordinary worker failure leaves
the other workers running. Stopping a whole `pair` marks its result as cancelled even
if the driver has finished, preserving the driver's output and both workers' usage.

Each strategy decides what a refused leg means and returns what it already paid for:

| Strategy | A refused leg |
|---|---|
| `fanout` | A `failed (limit)` section beside the finished ones; the aggregate is `ok: false`. |
| `pipeline` | The chain stops at the refused step and returns the last output plus a `failed step` note, `ok: false`. |
| `map` | Items are capped at the run's remaining children (less the splitter) and the rest are reported as not run; the aggregate keeps every finished item. |
| `critic-loop` | A refused critic or revision returns the last reviewed draft, `ok: false`; a refused generator leaves no draft. |
| `magi` | A refused voter is a missing ballot, named in a `not run: …` line. With any refusal there is no best-by-confidence fallback and a ruling needs a majority of the full roster, so a split or lone partial panel ends `ok:false`/`limit` with the cast answers listed. The reflection round is skipped, and named, unless the run has at least one token and one child per core left. |
| `council-rounds` | Stops convening at the first round with a refused voter and decides it over the votes cast, with no best-by-confidence fallback; names the voters that did not run and keeps the previous round's debate. A round in which every voter was refused did not convene: the report shows the previous round's tally and round count. |
| `debate` | Like `council-rounds`: the `bestOf` quorum decides over the votes cast, with no best-by-confidence fallback; a split partial panel ends `ok:false`/`limit` with the cast answers listed. |
| `judge` | With fewer than two valid proposals the run returns the available material unjudged and skips the arbiter. With a partial ballot it reports how many proposals arrived and which were excluded. A failed arbiter returns the available answers unjudged. |
| `compete` | Refused competitors drop out; a refused arbiter returns every valid diff unjudged, `ok: false`, no winner. |
| `synthesize` | A refused gatherer is a missing gatherer (coverage note); if the merge fails for any reason, the gatherers' unmerged findings are returned after "The synthesis did not complete (…)", `ok: false`. |
| `pair` | A refused driver fails the pair; a refused navigator adds "navigator did not review" and the driver's result stands. |

## Roster-role ensembles

A team member is a bare agent name OR an inline `{ agent, role, model, skills, timeoutMs }` map that specialises
ONE agent (`roster.ts` · `rosterSpec` normalises both). So `review` is one `reviewer` agent run under
four lens roles (CORRECTNESS · SECURITY · PERFORMANCE · TESTS), not four files. Every strategy must run members
through `rosterSpec` to honour the specialisation — **`critic-loop` is the one to watch**: it resolves
`generator`/`critic` to full specs so a role-carrying roster works, while still accepting a bare-name
`params.generator`/`critic` override.

The `council` tool also accepts temporary `members`, with the same member shape. These override the
named roster for that invocation only: no team or persona file is created or changed. An empty or
invalid list is an error, not a request to silently fall back to MAGI. External actors such as
`params.judge`, `params.synthesizer`, `params.generator`, `params.critic`, and `map`'s `params.verify`
accept a bare agent name
or an inline member specification, so the arbiter can have its own role and model too.

A member's nonempty `skills` list is an exact-name worker instruction handoff: Pi loads those
instruction bodies into that leg's native skills section before its first model request. Missing or
model-disabled skills fail the leg; this changes no tool permissions. Other installed skills remain
available as metadata to discovery extensions for on-demand loading.

Same-agent members are disambiguated in the live `f9` tree by a role hint (`reviewer · SECURITY`) via
`rosterNodeKeys`/`roleHint` (`roster.ts`) + the SDK's per-run key (`sdk.ts`). If you touch either, keep
the seeding loop and the SDK key derivation in lockstep, and inject any per-run protocol via the TASK
text, never `role` (or the derived tree key drifts from the seeded one).
The short hint is never used to recover a participant's model or effort. SDK lifecycle callbacks
carry a frozen `AgentAttemptIdentity` beside that key, containing only the actual agent, full role,
explicit model and requested thinking. This preserves distinct inline selections for repeated roles,
auxiliary actors and custom strategies that invoke members in a different order. Recovery updates the
same logical key with the new attempt's model; observed terminal metadata remains separate from the
request. Tasks and result grants are excluded from this display identity.

## The built-in strategies

| Strategy | Mechanism | Params (default) | Comm/engine features |
|---|---|---|---|
| `fanout` | Every roster agent on the same task in parallel, then `aggregate`. Sections are labelled by lens (`reviewer · SECURITY`); `structured.results[i].member` carries the label when it differs from the agent name. | — | roster-role |
| `pipeline` | Roster in SEQUENCE, each builds on the prior output; answer = last step. | — | roster-role |
| `map` | A splitter breaks the task into a runtime list; a worker runs once per item in parallel, then `aggregate`; sections are labelled `item N: <text>`. | `maxItems` (default AND ceiling: the children the run has left − 1 without verification, halved and rounded down with `verify`, minimum 1; the splitter takes a slot; a larger value is clamped and the drop is noted in the output), `peers` (false), `ownership` ("off" — "off"/"declare"/"enforce": ignore, record, or gate on the splitter's per-item `writeSet`; always exposed as `structured.items`, a per-item status ledger), `verify` ("" — agent that re-checks each COMPLETED item read-only; one extra child per completed item, empty = off) | roster-role, opt-in peers |
| `critic-loop` | Generator proposes, critic attacks; `reject`/`revise` triggers another draft, and only explicit `approve` succeeds. Exhaustion fails closed with the last reviewed draft + unresolved critique (never an unreviewed tail revision). | `generator` (roster[0]), `critic` (roster[1]), `rounds` (positive integer, 3), `defects` (false; [text review](#defect-driven-review)) | roster-role, `outputContract` |
| `magi` | Parallel INDEPENDENT votes from distinct-persona cores → majority/unanimity, tally + minority report; one anonymised reflection round by default. A core whose reflection leg fails (other than a stop) keeps its round-1 vote; the footer says so, and a reflection skipped for budget is named (`token budget`/`child budget`). | `aggregate` ("majority"), `reflect` (true) | vote reducer |
| `council-rounds` | Multi-round `magi`, best-of-X: the whole roster re-deliberates carrying the debate forward until a supermajority, else best-by-confidence on the last round (a round with a refused voter ends the convening with no fallback). | `rounds` (3), `bestOf` (majority), `aggregate` ("majority") | vote reducer |
| `debate` | 2+ members work the same task in parallel and exchange positions LIVE via `contact_peer`, then a majority vote settles it. | `bestOf` (majority), `aggregate` ("majority") | **peers always**, vote reducer |
| `judge` | A panel answers in parallel; one impartial arbiter picks on an anonymised, shuffled ballot. Only a successful arbiter result can select a winner; partial structured output from a failed/aborted arbiter fails closed. | `judge` (required), `contract` (none) | judge reducer |
| `synthesize` | Parallel gatherers → one synthesiser merges the findings, labelled by lens like `fanout`, into a single coherent answer (the "reduce" `fanout` lacks). Partial panels explicitly name missing gatherers in the merge input, returned output and coverage metadata. | `synthesizer` (roster[0]), `peers` (false) | roster-role, opt-in peers |
| `pair` | A driver executes while a navigator inspects the same ground live (risk checklist up front, corrections per milestone, final review attached). | — | **peers always** (both legs) |
| `compete` | N competitors implement the same task in ISOLATED git worktrees; a successful blind judge picks; the winner is returned as a unified diff for the SUPERVISOR to apply. If judging fails, every valid diff is returned unjudged and the strategy fails closed. | `judge` (required), `ballotDiffChars` (6000) | **`isolation: worktree`**, judge reducer |

`fanout`, `pipeline`, `pair` read no params and omit the schema.

For `critic-loop`, `structured.status` describes the review independently of the run lifecycle.
Only an explicit successful critic approval of a visible draft yields `approved`.
An empty, whitespace-only or terminal-control-only draft is `unverified`: it consumes
no critic round. If a revision is empty, the last reviewed draft and unresolved critique
remain available. This holds with and without defect tracking. A final negative verdict at the
round cap or a refused budget admission yields `exhausted`; a stop yields `cancelled`. A broken
review protocol or other failed leg yields `unverified`. The original error and failure kind
remain available. Neither a draft's status field nor text claiming approval decides the outcome.
Approval means the critic accepted the draft, not that an external command verified it
or the operator accepted it. The strategy also sets `AgentResult.criticReview` from its
own status and round counter, separate from the generator's structured fields. Rounds
count critiques entered, not successful verdicts: an interrupted critique counts, and
a stop or failure before the first critique leaves zero. If the run is stopped while
its first generator is timing out, the loop reports cancellation; the generator's own
failure remains a timeout. No review is inferred if the strategy never returned a result.

`map`'s `verify` is the one mechanism here with a measured multi-agent gain in the literature: a
single read-only review pass per completed unit of work, not swarm autonomy for its own sake. It
runs one extra child per COMPLETED item (a failed item has nothing to re-check), through the same
`sdk.parallel` wave as the workers, so `maxChildren`/`maxConcurrency`/`budgetTokens` still bound it
— `map` automatically reduces the item ceiling (from the run's remaining children) to leave one verifier slot per item. With the default
`maxChildren: 64` and a fresh run, that allows 31 items (1 splitter + 31 workers + 31 verifiers); a lower `maxItems`
can leave more room for optional model recovery. It pays for a batch where a wrong answer is
expensive and hard to eyeball after the fact (security-sensitive edits, long-tail correctness);
it costs more than it is worth for a low-risk sweep a supervisor can spot-check itself.
A verifier's stance is read via the SAME
`outputContract: "default"` machinery the ordinary `critic-loop` uses for its critic (`structured.stance`):
`"approve"` passes, anything else — an explicit reject/revise, a missing stance, or a verifier leg
that itself failed to run — flips that item's `structured.items` ledger entry to `status: "failed"`
(`failureKind: "verification"` for an actual negative verdict; the verifier's own `failureKind` when
its leg couldn't run at all). Either outcome fails the overall map run. The report retains the worker's
output, the cause and the item-level status. With ownership enabled, the splitter must use
repository-relative paths when it declares a write set. An invalid declaration fails before
workers start. Each worker receives its own declared paths in its brief. An explicit empty list
asks that worker to leave files untouched.
Path declarations communicate assignments and allow overlap checks. Filesystem access follows the
worker's tool grants.

Every strategy that runs more than one round or step (`council-rounds`, `debate`, `magi`,
`critic-loop`, `pipeline`) stops at its own round/step boundary when the run is cancelled: an aborted
run must not keep convening rosters nobody will read. A cancelled result comes back `ok: false` with
`failureKind: "abort"` (and a `cancelled`/`status: "cancelled"` marker), so the supervisor
records it as CANCELLED rather than as a deliberation that completed without a ruling, and the work
already paid for (the last good draft / the upstream step's output) rides along in `output`.

**A strategy must check BOTH forms of the abort, and the leg form is the load-bearing one.** The run's
`AbortSignal` reaches a strategy along two paths, and both are live: the ENGINE (`buildEngine(signal)`,
so a leg already running settles) and the SDK (`extension.ts` passes `signal:` to `runPersonaStrategy`
for the `council` tool → `SDKDeps.signal` → `sdk.signal`). So `sdk.signal?.aborted`
is a real early-out, not a dead branch — check it before convening another roster.

It is not sufficient on its own, for two reasons. A strategy can be run with no signal at all (any
caller that omits `signal:` still gets an engine-level abort through its legs), and `sdk.signal` is
only READ at your boundaries — a stop that lands mid-round is invisible to it until the boundary after
next, while it is already visible in the legs that just came back. Legs settle, they do not throw:
check them too (`every`/`some` on `failureKind === "abort"` at the boundary you just crossed).

### Defect-driven review

For a **text draft** with specific, checkable issues, enable tracking on the existing
`critic-loop`. The usual loop is unchanged when `defects` is absent or false.

```json
{
  "strategy": "critic-loop",
  "roster": "repair",
  "params": { "defects": true, "rounds": 3 },
  "question": "Report the sum of 19 and 23 in euros. Check both the amount and the currency."
}
```

The critic uses the bundled `defect-review` contract, not the writer's assertions.
An example first review and a later check of the revised draft `42 EUR`:

```json
{"result":"Correct the total.","stance":"revise","defects":[{"id":"D1","issue":"Wrong sum","state":"open","evidence":"The draft says 41; 19 + 23 = 42."}]}
```

```json
{"result":"The total now matches.","stance":"approve","defects":[{"id":"D1","issue":"Wrong sum","state":"fixed","evidence":"42 EUR"}]}
```

- There are at most eight distinct issues (`D1`–`D8`) per run and 1–8 rounds
  (default 3). The usual child and token limits still apply. The mode adds no
  worker or extra model call per round.
- Every review must cover **all** known IDs, including earlier fixes. New issues
  start open. Keep the issue text stable (up to 200 characters); IDs and issue
  descriptions must be unique within a check. Open issues require a reason.
  A fix requires a nonblank quotation that occurs in the current draft as shown
  to the critic (line endings normalized, terminal controls stripped, without
  the quote prefix). The quote lets the operator inspect the claim; it does not
  prove the fix. Use plain text for issues and evidence (512 characters per
  evidence field). The structured report is bounded to 12,000 characters across
  keys and strings. These checks apply even with a custom contract override.
- The writer gets the objective, previous draft and open issues. The next critic
  gets the full checklist to catch regressions. Only `approve` with no open issues
  and a nonempty draft succeeds. An initially clean draft uses `defects: []`.
  `revise` and `reject` require at least one open issue.
- In defect mode the result's `structured` holds only `status`, `rounds` and `criticOk`
  (a stop adds `cancelled`); the generator's own structured fields are not carried.
  The ordinary critic-loop keeps them.
- Omitting a known ID, fabricating a fix on an identical draft or contradicting
  the stance makes the review `unverified`. An invalid check commits no changes.
  Repeated open issues alone **do not** stop a repair. At exhaustion the supervisor
  receives the last open issues and the draft, without a new unreviewed revision.
  If the recheck failed, those issues are labelled as previous observations, not
  findings about the unverified revision.

A valid check records the open IDs. Persona derives additions, fixes, regressions
and unchanged sets by comparing those checks. For example, `[D1] → [D2] → [D1]`
means D1 was fixed and then reopened, not that two rounds of editing improved
the result. The history describes the critic's judgments. Checking that a quote
exists cannot prove its meaning, run tests or verify a filesystem change.
Use worktree verification for command evidence. The operator decides acceptance.

## Bias-guard invariants (do NOT "fix" these)

The reducers and independence rules are the quality guarantees. Breaking them silently degrades every
council. They are enforced structurally, not by convention.

- **No peers on `magi` / `judge` / `fanout` (and `compete` / `council-rounds`) — BY DESIGN.**
  Independence is the bias guard: uncorrelated errors for a vote, and an anonymised ballot that cannot
  survive members who talked. These strategies never set `peers: true` and never read `params.peers`,
  so no persona or param can force cross-talk on them. Only `debate`/`pair` (where the live exchange IS
  the topology) and the opt-in `map`/`synthesize` use peers.
- **Anonymise + reorder before a judge.** `reduce.judge` (`orchestration/judge.ts`) strips author
  identity and shuffles order (`shuffleOrder`, shared by `judge` and `compete`) so neither identity nor
  position sways the pick.
- **Preserve dissent.** `reduce.vote` always returns the minority report alongside the winner — a
  ruling never hides who disagreed.
- **Quarantine invalid outputs, then degrade — never strand.** A candidate that emits no parseable
  vote is quarantined from the tally (`voting.ts`). When EVERY member fails to vote (common on small
  models) and `keepBestFallback` is set, the reducer surfaces the highest-confidence PROSE answer
  among the candidates that actually answered — ok ones AND contract-only failures (an engine marks
  a member that answered in prose instead of the vote JSON as `failureKind: "contract"`; hard
  failures stay excluded) — so `magi`/`council-rounds`/`debate` degrade to the strongest single
  response rather than returning `ok: false`. The "N invalid excluded" footer counts only
  genuinely-dropped candidates, not the surfaced prose.
- **A broken MODEL recovers only on the main model.** All strategies use the same SDK rule:
  `failureKind: "provider"` or `"unknown-model"` permits ONE recovery attempt on the supervisor's
  current model. This is explicitly authorized even when the initial member model was pinned or
  saved earlier. It never borrows a peer's model or searches arbitrary providers, and skips recovery
  when the main model is absent, already failed on that leg, or cannot fit the remaining child/token
  budget. Other failures (`abort`, `timeout`, `contract`, agent/infrastructure errors) are terminal;
  a stopped child never restarts. Strategy engine construction disables the ordinary provider
  reroute decorator so this is the first and only model switch. Every attempt contributes its usage
  and child count; recovery is reported through `modelRecovery` and a visible warning. MAGI discloses
  recovered cores in its ruling and keeps the recovered model during reflection rather than sending
  a core back to its broken assignment. Recovery is a degraded-mode safeguard, not a preference:
  sharing the main model can reduce reasoner diversity.
- **The contract instructs as well as validates.** An engine that receives `outputContract` appends
  the format block (`contractInstructions`, derived from the same pinned def it validates against)
  to the member's task — a bare generic agent votes as reliably as one whose `.md` spells the JSON
  out by hand.

## The vote reducer status model

`reduce.vote` returns one of `winner` | `tie` | `no_consensus` | `invalid_outputs`, plus `winner?`,
`dissent?`, `invalid?`, `tally`, `usedFallback`. `aggregate: "majority"` (plurality, with an optional
`threshold`/best-of-X) or `"unanimity"` (one vote key or fall back). `keepBestFallback` promotes the
highest-confidence candidate as `winner` on a tie / no-consensus / all-invalid rather than returning
nothing. Vote keys are normalised (`json-first`, `JSON_First`, `json first` → `json-first`) and a
`result` field counts as a vote when `vote` is absent.

## Param schema (declaration · validation · discovery)

Each strategy declares its params as `params?: Record<string, StrategyParam>` where `StrategyParam =
{ type: "string" | "number" | "boolean" | "agent"; default?; rosterIndex?; inheritRoster?; doc }`.
Agent-valued defaults name real agents; `rosterIndex` identifies an omitted selector's roster default,
and `inheritRoster` preserves a named selector's roster specialization where that strategy uses it.
Picker preflight reads these declarations instead of guessing participants from prose. `knownParams(name)`
(`strategy.ts`) exposes them. Two consumers:

- The **`council` tool** warns (via `ui.notify`, never hard-fails — I2 lenient) when a call passes a
  key the active strategy doesn't declare, e.g. `ignoring unknown param "reflct" for magi (known:
  reflect, aggregate)`. A correct call is behaviourally unchanged.
- The **`council` tool description** renders one line per strategy from the registry with its parameters,
  use case and roster. `judge` and `compete` require `params.judge`. `validateRequiredParams` flags a
  missing required value or a malformed required actor before a council starts or opens a model picker.
  The check includes the active council profile's parameters. Council runs report unknown strategies or rosters in their completion.
- **`/doctor`** lists each strategy's params live, so the schema is discoverable and this canonical
  table can't drift from the code.

Strategies still read their own `input.params` with inline guards. Each strategy decides how to
interpret optional parameters.

## How personas choose options

Options reach a strategy's `input.params` from four surfaces, all overridable by the supervisor
per-call:

1. **Author default (static)** — a persona's `council: { strategy?, roster?, members?, params? }` (tool-driven) or
   mandatory `orchestration: { mode, strategy, roster, params }` both carry a `params` map
   (`persona.ts` → `orchestrate.ts`). E.g. `council: { strategy: magi, params: { reflect: false } }`.
2. **Borrowed persona profile (dynamic)** — `council({ persona: "magi", question: … })` resolves that
   installed persona's already-expanded `council:` block. The caller remains active and retains its
   prompt, model, tools, and capability gates; only strategy/roster/members/params are borrowed. An unknown
   persona or one without a usable council is a hard error, never a silent MAGI fallback.
3. **Supervisor override (dynamic)** — the `council` tool accepts a per-call `strategy`, named
   `roster`, temporary `members`, and `params`. Params merge over the selected (or active) profile when the strategy stays the same.
   Switching strategy starts from that strategy's own defaults; only explicitly supplied per-call
   params carry across the switch. For example, `{ aggregate: "unanimity" }` overrides the active
   strategy for one invocation, while `council({ strategy: "debate", … })` does not inherit unrelated
   profile params. Explicit unknown keys still produce a warning (leniently ignored), never a hard
   failure.
4. **Preset (reusable bundle)** — `council: { preset: <name> }` expands `presets/<name>.preset.json`
   into `{ strategy, roster, params }`; authored fields win, params merge (`expandCouncilPreset`).
   Strategy/roster names are trimmed, and only those three preset fields are copied. Inline `members`
   belong in the persona's validated council declaration or the tool call, not in preset JSON.

An authored members-only declaration such as `council: { members: [reviewer, research] }` is valid
and defaults to `magi`. Its params remain in effect when a call explicitly selects that same default
strategy. Empty or malformed authored `members` are a configuration error, not an absent roster:
the parser retains the diagnostic and council resolution fails instead of choosing a fallback panel.
Correct or remove the field before calling that persona's council, even with per-call overrides.

The mandatory `orchestration:` path fires pre-turn on the raw user text, so it takes no dynamic
per-call params (author params are threaded intact) — that is the difference between the two modes:
`council:` is convened on demand and fully overridable; `orchestration:` runs the shape automatically. It stays inline (its result IS the first answer, unlike
the backgrounded `council` tool) and registers its own run-level abort, so shutdown ends the whole run.
Its runtime status survives the hand-off into the supervisor turn, which stays in the conversation
(a hidden message, or inside a deferred request's replay): only `ok:true` is presented as a ruling. A failed, cancelled, or unresolved run is visibly labelled as such, keeps its fenced evidence,
and must be repaired/re-verified rather than being laundered into a completion claim.

## Adding a strategy

1. `src/orchestration/strategies/<name>.ts` — export a `Strategy` composing `agent`/`parallel`/
   `reduce.*`. Declare `params` if it reads any, a one-line `when` (which problem class it fits), `roster`
   only where member position matters (`[splitter, worker]`), and `required` for params a call cannot omit.
   The `council` description is generated from these; never hand-write a strategy list. Inject any
   per-member protocol via the TASK text.
2. Register it in `strategy.ts` `BUILTINS`.
3. Add a unit test on a stub engine (assert the spec it builds, not a live model).
4. If it needs a new comm/engine capability rather than composing existing primitives, that is a core
   change — read [ARCHITECTURE.md](ARCHITECTURE.md) first (the SDK is the seam; keep it clean).
