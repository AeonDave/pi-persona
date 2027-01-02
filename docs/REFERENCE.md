# pi-persona technical reference

This is the canonical technical guide for the runtime surfaces that users configure through
personas, agents, teams, contracts, presets, and environment variables. The design contract
lives in [`ARCHITECTURE.md`](./ARCHITECTURE.md); strategy shapes and their complete parameter table
live in [`STRATEGIES.md`](./STRATEGIES.md). User-oriented orientation and operating examples start
in the root [`README.md`](../README.md) and [`EXPERIENCE.md`](./EXPERIENCE.md).

## Tool inventory

Which tools a model can call depends on the session, the active persona and the worker's grants.

| Available to | Tools | Use |
|---|---|---|
| Pi sessions | `read`, `write`, `edit`, `bash` | Read files and images, create files, make targeted edits and run shell commands. |
| Pi sessions with native search enabled | `grep`, `find`, `ls`, plus `powershell` on Windows | Search text, find paths, list a directory or run PowerShell. Explicit tool selections take precedence. [Activation and examples](#native-ossearch-tools) |
| Pi sessions with optional host tools enabled | `codemode`, `tool_search` | Combine calls in JavaScript or discover deferred tools. [Calling tools from codemode](#native-codemode) |
| Pi sessions connected to an MCP server with resources | `list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource` | List and read shared resources. Each server can also supply its own tools. |
| Supervisor | `agent_name`, `models` | Name the session and find eligible models. |
| Supervisor | `delegate`, `intercom`, `council`, `flow` | Assign work, contact a worker, run a strategy such as MAGI, or run a multi-step script. |
| Supervisor | `script`, `monitor`, `timer` | Run a background command, react to its output or exit, or schedule a wake. [Jobs and timers](./MONITORS.md) |
| Supervisor | `code_outline`, `show_image` | Find named declarations and their line ranges, or display a local image in the terminal. Workers can also receive `code_outline`. |
| Sessions joined to Exocom | [13 Exocom tools](#exocom-collaboration-tools) | Find peers, exchange messages, coordinate tasks and share evidence across independent Pi sessions. |
| Workers with the corresponding grant | `contact_supervisor`, `contact_peer` | Contact the supervisor, or send a one-way message to an eligible sibling. |

## Core API

The runtime is composed from a small, fixed set of primitives. A strategy is a TypeScript file
composing the **Strategy SDK**; a persona picks whether and how those run. `magi` is a `.md` persona
plus a file that calls `parallel` and `reduce.vote`.

**Strategy SDK** (`src/orchestration/sdk.ts`) — the primitives available to a strategy:

| Primitive | Does |
|---|---|
| `agent(spec, { reserveChildren? }?)` | run one sub-agent and return a structured `AgentResult`; `spec` may carry `name`, model, tools, skills, or `outputContract`; optional reservations protect mandatory later legs from model recovery |
| `parallel(thunks, {concurrency})` | run many at once, bounded by the run limits; this also provides the basis of `map` |
| `reduce.aggregate(results)` | merge N results into one, used by fan-out |
| `reduce.vote(candidates, opts)` | tally the candidates' own votes and preserve `winner`, `tie`, `no_consensus`, `invalid_outputs`, and dissent |
| `reduce.judge(candidates, order?)` | anonymise and label candidates for an impartial judge, then map the verdict back with `pick(label)` |
| `roster.team(name)` | resolve the agents of a named team |
| `signal` · `limits` · `log` | cooperative abort, admission/runtime limits, and progress reporting |
| series and loops | plain `await` and `for`; strategies are TypeScript, so pipelines and critic loops are ordinary code |

The complete built-in strategy catalog and each strategy's declared parameters are maintained in
[`STRATEGIES.md`](./STRATEGIES.md). Parameters are declared per strategy and looked up by
`knownParams()`; `/doctor` exposes the same schema live. Unknown parameter keys warn but do not
hard-fail.

**Supervisor surface** — the tools and persona fields that drive those primitives:

| Surface | Does |
|---|---|
| `delegate` tool | spawn one or more sub-agents; interactive sessions always run it in the background (results return as completion follow-ups); headless `pi -p` always blocks and returns results inline. There is no `sync`/`async` parameter. A leg whose tool is silent longer than the idle window (180 s) fails with a message telling you to raise that leg's `timeoutMs`. A `tasks` fan-out's receipt pairs each run id with its call-sign, and one wake covers the whole batch. An optional `thinking` picks that leg's effort level (off…max); omission keeps the agent's own setting and the configured/inherited child default, and results distinguish requested from observed effort |
| `council` tool | select any installed strategy over a named roster or temporary inline `members`; voting strategies preserve tally and dissent. Interactive sessions run a council in the background, like `delegate`: a receipt with a run id now, ONE completion follow-up with the ruling (`intercom result { to: runId }` for the full payload); headless `pi -p` returns it inline. Use it when the method adds value (vote, arbiter's pick, critique loop, per-item sweep, rival builds), not for plain independent parallel work, which is `delegate`. The strategy list in the tool description is generated from the registry (`when`, positional `roster`, `*` for a required param); a call missing a required param (`judge` and `compete` need `params.judge`) fails at once with `council failed: "<strategy>" requires params.<key> — …` and launches nothing, while an unknown strategy or roster is reported by the run itself, in the completion follow-up. A persona's declared `council:` still resolves when strategy, roster and params are omitted. Per-strategy behaviour (section labels, MAGI reflection fallbacks) is in [`STRATEGIES.md`](./STRATEGIES.md) |
| `intercom` tool | observe and control internal runs with `peek`, `result`, `steer`, and `stop`; `results` lists saved reports, `conversations` and `forget` manage saved workers; `list`, `message`, `reply`, and `send` drive the coaching bus. There is no `wait`: a finished child wakes the supervisor through the completion follow-up |
| `timer` tool | read the fresh clock with `now`, or schedule an idle wake with `arm`, `cancel`, and `list`; alarms are one-shot and in-memory per session; an armed alarm shows as a row in the agent widget and F9 until it fires or is cancelled |
| `monitor` tool | run a bounded event-producing program and wake the supervisor on each nonempty stdout line (a job's completion is `script`); an active monitor shows as a row in the agent widget and F9 until it ends or is cancelled; see [`MONITORS.md`](./MONITORS.md) |
| `script` tool | run an asynchronous command with executable/args or inline shell code; `list`, `stop` and `result` expose active jobs, process-tree cancellation and retained logs; shown under Scripts in the widget and F9 |
| `flow` tool | run a script the model writes: it calls the session's tools, waits for workers, branches and loops on their results. One background run and one follow-up when it ends (inline headless). See [Flows](#flows) |
| `models` tool | current-first model shortlist with relative cost bands; a query searches the full eligible catalog in `provider/id` form |
| persona `mode:` | choose `solo`, `parallel`, `pipeline`, or `strategy` (with a `strategy: <name>` key) |
| persona `coaching:` | give children `contact_supervisor` for progress and blocking decisions |
| persona `delegation:` | require briefs, set an output contract, schedule disjoint writes, and order fresh verification |
| `isolation: worktree` | run in a clean temporary Git worktree and return an exported diff; invalid/dirty repositories fail before launch; failed export retains the worktree for recovery |
| agent `writeSet:` | repository-relative paths the agent alone writes by design (`research` declares `[.research/]`); a write-capable `delegate` leg that gives no `writeSet` of its own inherits it, so a persona that requires disjoint writes sees a declared owner instead of an unknown writer. Read-only legs do not inherit it. A directory owns its subtree; absolute, escaping `../`, Windows drive-relative paths such as `C:foo`, and `*`/`?` wildcards are invalid. Declarative, not a sandbox |
| `council: { preset }` | expand a reusable `presets/<name>.preset.json`; authored fields override the preset |
| `contracts/*.json` | define a hot-editable structured return requested through `outputContract` and pinned per run |

For `delegate`, `council` inline members and `sdk.agent`, nonempty `skills` selects exact installed
skill names for that leg. Their instruction bodies are loaded into Pi's native worker skills section
before the first provider request; absent or model-disabled names fail closed. The native metadata
list remains available to discovery extensions for additional on-demand loads, and the selection
does not add tool grants. With `skills` omitted or empty, Pi's default catalog lists eligible skill
names, descriptions and paths when the worker can reach `read` or `bash`.

If that worker has its own tool list, Persona adds `skill_search` to it. An extension that registers
the tool, such as Skill Optimizer, can then replace the full catalog with a short one; without such an
extension the name has no effect. Persona does not add it when the persona may not call `skill_search`, when
the agent denies it (`tools: { allow: [read, grep], deny: [skill_search] }`), or when `skills` is nonempty. A
persona's denial only stops this addition: a worker whose own list names the tool, or that inherits Pi's
default tools, can still have it. Deny it in the agent to remove it there.

Both worker engines keep selected skill bodies in the system prompt across compactions and check
them again on resume. In the supervisor, `/skill:<name>` puts the body in a user message and
`read` returns it as tool output. Once those messages leave the retained history, the summary
determines which instructions remain available until the skill is loaded again.

`models` without a query shows up to 40 entries total, including the current model when available,
with the current model first. Recommendations stay within its provider, textual name root and
numbered major generation, retaining the newest representative of each distinct variant. Remaining
candidates are ordered `cost:low` → `medium` → `high` → `unknown`, then by numeric version within
each band. For example, a supervisor on one generation sees the newest available model of each
sibling variant in that generation before considering older models. The rule reads catalog IDs, without a model-name table;
gateway vendor/region namespaces remain distinct from the model's family and generation.
If the current name has no numeric version, only provider and textual root constrain the list.
The list is not filled with older or unrelated models just to reach the cap; explicit searches and
model assignments retain the full eligible catalog. With no current model, discovery falls back to
a general shortlist sharing each provider's cap across name roots. Names are proximity hints,
not release-date metadata or proof of task fit. `★` identifies the session
provider; authentication alone does not prove that an account supports every model in its catalog.

Model details expose host metadata for context and reasoning support. `cost:low`, `cost:medium` and
`cost:high` are relative advertised API-cost bands among recent candidates of the same provider,
using equal input/output token quantities. They are not quality, throughput or reasoning-effort
ratings, and do not describe subscription billing. Missing/zero prices or an insufficient comparison
set yield `cost:unknown`. The supervisor chooses task fit using these hints and the task's difficulty;
thinking effort remains the separate delegated-thinking preference (inherited by default).

The supervisor brief reuses a cached current-provider candidate list. Discovery runs on first use,
when the base model changes (provider or model id), or on an explicit `models` query; ordinary turns
do not rescan. Switching to another provider therefore replaces the cached candidates, including
its lighter variants when present. The current provider is a default, not a user restriction: an
explicit worker-model request may select another configured provider. The LLM retains the choice.

The delegate tool's optional `name` is carried into `AgentRunSpec.name` and reaches both engine
backends, keeping a caller-provided run label available in the live tree and runtime result. A
successful or stopped run announces ONCE: the idle-gated completion follow-up is the single
settlement surface (the agent-tree row already settles immediately). A failure keeps an immediate
operator surface — in the TUI a durable expandable card with the agent, model, elapsed time and a
concise cause (expansion retains the full technical diagnostic); other modes use a concise
sanitized notification. These operator-only cards do not inject context or start a second turn.
The model-facing report remains independently idle-gated; a UI notification failure cannot discard it.
`intercom send` uses the registered recipient's assigned name in its card. Expansion retains the
exact bus handle and sent message; the saved receipt preserves that identity after the worker exits.
Delegate launch receipts retain the requested effort selected at launch, including agent defaults
and the configured or inherited child setting. Every known level, `off` included, appears in full
beside the model through one shared `model · effort` formatter (also used by the live tree, F9,
council launch rows and Exocom peer rows); an unknown effort is omitted. The live tree row
shows the same resolved effort as the card, and `requested→observed` once Pi reports a different
level. Long model names cannot consume the effort's reserved space. History uses the saved
selection, not current settings. This launch snapshot is separate from Pi's observed runtime effort
in F9. While a call's arguments are still streaming, every pi-persona tool card renders one pending
line (`<tool> ⠋ preparing…`, Pi's Loader frames) and switches to the full card when Pi reports the
arguments complete. If preparation stays active for 3 s, the same line shows elapsed seconds
since that preparation began. This is not a worker runtime, ETA or launch receipt. After 3 s of
unchanged arguments it stops and the card renders from the arguments at hand, so a restored call saved
without its result, a discarded row or a stalled stream settles on its normal card.

A parallel `delegate` refusal for missing `writeSet` keeps its short remedy in the collapsed card.
Expansion also shows a bounded snapshot of the original arguments, the effective concurrency, and
each task's ownership assessment: requested fields, inherited agent settings, and why its
tools or MCP access make it a potential writer. Top-level single-worker fields remain visible so
misplaced `tools` or `writeSet` values can be diagnosed. These diagnostics are saved with the result
for later inspection; omitted fields stay distinguishable from explicit empty grants, and truncation
is marked. They are presentation details, not an extra copy of the request in the model-facing error.

### Native OS/search tools

Pi-persona adds Pi's own `grep`, `find`, and `ls` to implicit default toolsets, plus native
`powershell` on Windows. Startup activation requires the complete native `read`/`bash`/`edit`/`write`
base set and no configured `defaultTools` list; a partial selection is preserved. Default in-process
workers receive additions only when no explicit worker grant, host `defaultTools` choice, or explicit
supervisor CLI tool selection exists. The CLI check suppresses automatic additions; it does not make
workers inherit the supervisor's entire CLI tool selection. Schemas, execution, cancellation,
rendering and output caps remain Pi-owned.
Explicit allowlists, exclusions, empty worker grants and persona permissions remain restrictive;
custom tools with these names are not replaced.

For a direct native `bash` or `powershell` result that Pi has already truncated **and**
saved, Persona can shorten the displayed tail. Recognized monotone progress redraws and
runs of at least ten passing Node (spec) or Cargo rows keep both ends and an omission count.
Check the full-output path for individual successes. Errors, nonmatching lines, exit status
and Pi's recovery notice stay in place. No file is opened by this projection. It skips nested
calls, replacement tools and missing spill paths. It does not change interactive `!` commands,
the shell backend, streaming, or codemode's programmatic shell response.

A configured `defaultTools` list is treated as an explicit selection even when it contains only
Pi's `+name` modifiers. To opt those tools in while keeping a modifier-based loadout, include them
in the list yourself, for example `defaultTools: ["+codemode", "+grep", "+find", "+ls"]`;
on Windows, add `"+powershell"` when you want Pi's native PowerShell tool too.
With implicit defaults or a list of additions, the TUI can suggest missing native tools and
Pi's built-in `codemode` at startup. The latter lets the model combine calls and filter results
in scripts. It is not automatically enabled by Persona. Pi may already activate it for MCP.
The notice also includes [persona preferences](#persona-tool-preferences). Use `/doctor` for
a read-only report. It groups recommendations by current state: active, inactive, denied
by the persona or a known CLI restriction, unavailable in the visible registry, or indirect
(deferred or reachable through scripts). These are not guarantees of execution or installation.
Pi can omit excluded tools from the registry. Optional `tool_search` can help discover deferred
tools; it is not part of the automatic fix.

**To change the defaults**, run `/doctor fix` in the interactive TUI. Check the user file path,
current selection and proposed JSON. Cancel is the first choice; only an explicit Apply saves.
The edit affects **all projects using this Pi profile**, including workers that inherit its
defaults. It only adds Pi's own search tools, Windows PowerShell and codemode as needed, never
custom tools, MCP or a persona's arbitrary tool names. A first explicit list also keeps the
native additions that would otherwise disappear. The read-only report shows the same field
to merge manually, not a replacement for the whole file. For example, an implicit Linux
profile with native search active and codemode inactive gets:

```json
{"defaultTools":["+grep","+find","+ls","+codemode"]}
```

Pi's user file is `<agentDir>/settings.json`, not `persona/settings.json`. Check the path in
the preview. Custom SDK hosts should align `PI_CODING_AGENT_DIR` with their agent directory;
Pi's extension API doesn't expose an independently supplied SDK storage path. Read-only files
are not replaced. On POSIX the replacement must retain the owner, group and mode bits; the
edit is a file replacement, not a way to preserve custom ACLs or extended attributes. Use
manual editing when those matter. The command does
not call a model, edit project settings, activate tools in the current turn or reload Pi.
Use `/reload` when ready, or restart. To undo, restore the previous field (remove it if it
was implicit) and restart. Explicit selections, removals, `defaultTools: []`, CLI overrides
and incomplete native base tools do not receive a fix. Neither do unsafe files or effective
lists that differ from the user file, for example after project additions. A changed file or
selection during the dialog requires a fresh review.

Pi's SDK `noTools: "builtin"` selects the initial loadout; it is not a hard allowlist and the public
extension API does not expose that flag. If an SDK caller explicitly restores all four native base
tools, that selection is indistinguishable from implicit defaults and may receive the additions.
Use an explicit tool allowlist, exclusions or `defaultTools` when the selected names must stay fixed.

Pi's grep/find implementations may download their native `rg`/`fd` helper binaries on first use if the binaries are not already available. Pi-persona adds no dependency or search implementation, but use is not guaranteed to be network-free.

### Nested project instructions

The package also supplies a standalone Pi extension for directory-scoped `AGENTS.md` guidance.
It applies in trusted workspaces after Pi loads a context file from the working directory or one of
its ancestors. A workspace instruction file still counts when a symlink or junction makes Pi
list that same file only once under the global path. A separate global file alone does not count.
Add a workspace `AGENTS.md` if only nested files exist. Pi's `--no-context-files`
and `-nc` disable the feature, including for CLI-launched Persona workers. The extension works
with or without a selected persona. Installed Persona workers load it through Pi's normal extension
discovery.

An explicit path access through Pi's native `read`, `ls`, `find`, or `grep` identifies applicable
nested instruction files. Before native `edit` or `write` can change a file in that scope, the model
must receive each applicable instruction file through Pi's native `read`. If Pi returns a page,
continue at the indicated line offset until the whole file has been read, then retry the edit from
the next model request. The same gate applies inside codemode, so a script that reads the guidance
and tries to write in the same request must retry from the following request. Narrower directories
take precedence. Per directory, `AGENTS.override.md` takes priority over `AGENTS.md` and `AGENTS.MD`.

The extension uses filesystem metadata to discover instruction files and relies on Pi's read tool
and policy hooks for content. Missing read permissions, filtered output, symlinked instruction
files, and instruction files larger than four native read windows (200 KiB) can prevent scoped
edits. To repair a regular instruction file, including one that is too large, edit it directly.
Applicable parent instructions, higher-priority overrides, and the session's tool permissions
still apply.
The extension checks every applicable ancestor, including in deep worktrees. It keeps a bounded
text cache for compaction. Each file can use up to one native read window, with four windows
shared across all files. For guidance outside that cache, each page must remain visible in the
request. If compaction drops a page, read the file again.
In codemode, use `text(await tools.read({ path, offset, limit }))` for one page per call, with
a line count small enough to display the entire result. If a single line is too long for
Pi to display, split that line in the instruction file.
Changes to the instructions, reloads, and session tree navigation require a fresh read.
The checks cover paths reported by native tools and resolved within
the real workspace. Another alias of a workspace path that does not resolve back to it, such as a
Windows loopback share (`\\localhost\C$\...`), is not checked. Shell commands and recursive
searches may touch paths outside that view. When
an installed extension rewrites native tool paths, load the rewrite before this entry so the final
path is checked. Extensions that transform subsequent model requests must preserve the guidance.

To try only this extension, run `pi -e /path/to/pi-persona/src/project-instructions.ts`. To enable
only this entry from an installed package, select it in Pi's `settings.json`.

```json
{
  "packages": [
    {
      "source": "npm:@aeondave/pi-persona",
      "extensions": ["src/project-instructions.ts"]
    }
  ]
}
```

For an installed package that already loads Persona, exclude `src/project-instructions.ts` in
`pi config` to turn off nested guidance for that profile.

### Persona tool preferences

A persona can recommend up to 16 distinct tool names in its Markdown frontmatter. For example,
a code-review profile can use this list.

```yaml
preferredTools: [grep, code_outline]
```

| Persona | Preferred tools | Where they help |
|---|---|---|
| Dev, Elite | `find`, `grep`, `ls`, `code_outline`, `powershell` (Windows) | Locate files, inspect declarations, and check the surrounding workspace. |
| Audit | `grep`, `code_outline` | Check findings against source lines and declarations. |
| Planner | `find`, `code_outline` | Locate the files and interfaces affected by a proposed change. |
| Data | `find`, `grep`, `code_outline` | Trace inputs, queries, and pipeline code. |
| Researcher | `find`, `grep` | Locate and cross-check local sources. |
| Reverser | `find`, `grep`, `ls`, `code_outline` | Inventory artifacts and inspect accompanying source files. |
| Swarm | `find`, `council` | Enumerate file-based work and run the configured batch. |
| Multiagent | `delegate`, `intercom` | Hand off work and communicate with workers. |
| MAGI, Judge | `council` | Convene the persona's decision panel. |

Use `/doctor` to see the current persona's preferred tools for your platform and which are active.
This list helps with setup; it does not rank tools for the model. To guide a choice, put a
specific trade-off in the persona body. For example, prefer a direct read for one value,
but compute a total over many rows before returning data. Leave the method open where
the task offers no clear advantage.

Eligible inactive preferences appear alongside the general suggestions at startup or when
selecting the persona through `/persona` or F8. The TUI suggests each missing name once per
session activation. Startup advice runs after all `session_start` handlers, so tools enabled
during startup by MCP are already counted. There is no notice when nothing new is recommended.
Custom tools are
suggestions for manual review only. Tool permissions and worker grants are configured
separately through `tools`. An empty `preferredTools: []` opts out of suggestions and the fix
for that persona. Omitting it keeps the general recommendations.

### Multilanguage code outline

`code_outline({ path, query?, limit? })` reads one regular source file from the current directory
or an absolute path. It returns named declarations, their kind and container, and inclusive line
ranges. `query` matches a literal substring of the name, kind or container, ignoring case.
`limit` accepts 1–200 rows and defaults to 80.

Input is capped at 256 KiB, formatted text at 16 KiB and UTF-8 JSON at 32 KiB. Both outputs
contain the same rows. When either budget is reached, `totalMatches` still counts all matches
and `hasMore` identifies an incomplete list. The text header shows the language, grammar and
SHA-256 of the bytes read. Exceptionally long paths display a marked suffix. Invalid UTF-8,
syntax errors and unsupported extensions produce an error.

In the TUI, the compact card shows returned/matching counts and up to four declaration rows with
their containers and line ranges. Click or use Pi's expand binding to see all returned rows and
technical metadata. Expansion cannot recover rows omitted by the query/output limits; `hasMore`
and `truncated` remain explicit. The model-facing result retains its canonical text and provenance.

This is a bounded syntax outline, not a complete symbol index. It recognizes JavaScript function
expression bindings and class arrow fields, callable C/C++ declarators (including functions that
return function pointers, while excluding function-pointer data), C++ destructors and qualified
out-of-line methods, Rust trait methods, and C# file-scoped namespaces. Recognized namespace and
type scopes are attached to their members; C++ qualified methods are placed under their declared
scope without duplicating lexical namespace prefixes, including when globally qualified. A
declaration and its separate out-of-line definition can appear as separate rows; names are not
resolved or deduplicated across syntax nodes.
In particular, a C++ namespace-qualified free function can be labeled `method`: the kind is a
syntax classification and does not establish whether its qualifier names a class or a namespace.

Extraction also rejects inputs exceeding depth 256 (root-relative AST/helper traversal or container
nesting), 100,000 shared traversal/helper work units, or 4 MiB of aggregate UTF-16 symbol metadata
(names, kinds and containers). These budgets apply before query filtering and row selection: a
nonmatching query or `limit: 1` cannot bypass them. Exceeding a budget is an explicit resource-limit
error, not a partial outline with a misleading exact count. Inspect smaller source excerpts instead.
Parsing itself remains synchronous and input-bounded; these extraction limits are not a parser
wall-clock timeout.

One MIT-licensed `@vscode/tree-sitter-wasm` dependency supplies all parser grammars. Parser/WASM initialization and finite grammar loading are lazy until an authorized tool call; the AST-only core remains pure and does not read files or initialize Pi. Trees and parser instances are disposed after each extraction; no source index or persistent cache is kept.

Supported filename families are JavaScript (`.js`, `.jsx`, `.mjs`, `.cjs`), TypeScript (`.ts`, `.tsx`, `.mts`, `.cts`), Python (`.py`, `.pyi`), Go (`.go`), Rust (`.rs`), C# (`.cs`), and common C/C++ source/header extensions. C `.c` and ambiguous `.h` are explicitly reported as C-family and parsed with the bundled C++ grammar; C syntax recognition does not establish strict-C validity or compile the file. C# output outlines source only—not VB/F# or .NET binary decompilation. Syntax outlines do not resolve names, type-check, compile, or prove runtime behavior.

The tool is available to the enabled supervisor subject to call-time persona permissions. Only the bundled read-only `scout`, `reviewer`, and `architect` agent allowlists include it by default; custom explicit allowlists and exclusions are not widened.

### Charts and data structures

In the interactive terminal, Persona draws fenced `viz` blocks in answers, in your own messages
and in expanded summaries. You don't have to ask: a short guide in the system prompt (about 250
tokens) teaches the format and tells the model to draw where a picture explains better than words.
The model decides. There is no tool call, and only the source
stays in the session and in the model's context.

The first line is the kind and the title. Data follows as CSV with a header row; the first column
is x or the label.

| Kind | Data | Notes |
|---|---|---|
| `line`, `scatter` | `x, series, series…` | up to 8 series; x can be numbers, ISO dates or labels (`scatter` needs numbers) |
| `bar` | `label, series…` | negative values grow to the left of a shared zero line |
| `hist` | raw numbers | bins are chosen automatically; shows n, mean, median and standard deviation |
| `box` | `group, raw numbers…` | whiskers reach 1.5 times the box, circles are outliers; start group names with a letter |
| `heat` | a labelled matrix | values around zero use a two-sided color scale |
| `array` | `2, 5, 8, 12` | `lo: 0, hi: 3` adds pointers, `dim: 0..1` marks ruled-out cells; `name: 1, 2` adds rows |
| `bits` | `name, width, value` | up to 64 bits as one register, high bit first; longer layouts as rows of 32 bits, or 16 or 8 on narrow terminals |

`line` and `scatter` also accept these lines, with or without data:

- `y = sin(x)/x` or `model = 2x + 1`: a formula in x. It supports `+ - * / ^`, parentheses, `pi`, `e`,
  and the usual functions, such as `sin`, `exp`, `ln`, `log10`, `sqrt`, `abs`, `min` and `max`.
  `log` is the natural logarithm. Formulas are parsed as arithmetic, never run as code.
- `x = -2pi..2pi` or `y = 0..100`: an axis range. `y = log` or `y = 1..1e6 log`: a logarithmic axis.
- `fit`, in `scatter`: the least-squares line of the first series.

````markdown
```viz
array Binary search for 23
2, 5, 8, 12, 16, 23, 38
lo: 4, mid: 5, hi: 6
dim: 0..3
```
````

Pi itself draws Markdown tables, LaTeX and Mermaid. Use a Mermaid flowchart for graphs, trees,
B+ trees, linked lists and pointers from stack to heap. Persona does not duplicate them.

| Terminal | Line and scatter | Everything else |
|---|---|---|
| Kitty, Ghostty, WezTerm, Warp, iTerm2 | native graphics | blocks and box characters |
| Windows Terminal, macOS Terminal, VS Code, most Linux terminals, tmux | Braille dots | blocks and box characters |
| Linux console, old Windows console | half blocks | the characters their fonts include |
| `NO_COLOR`, `TERM=dumb` or no UTF-8 | ASCII | ASCII |

Native graphics follow the same rules as image previews: `terminal.showImages` turns them off, and
Herdr uses characters unless you select a protocol. Changing `terminal.showImages` applies to charts
already on screen after a resize. Your messages and blocks inside lists always use characters.

A chart is at most 84 columns wide and needs 30. Longer charts show the first 40 bars or rows, or 20
boxes, and say how many are missing. A formula that grows far beyond the rest of its curve is cut,
with a note. One that oscillates faster than the chart can show is refused: narrow the x range. A
spike narrower than a sixtieth of a character column can be missed. Times without a zone are read as
UTC, and times without a date may pass midnight once. A block is limited to 64 KiB. When a block
cannot be drawn as written, for example because a value is not a number or the header is missing and
unclear, Persona keeps its source and adds the reason.

Write numbers as `1200` or `12.5`. They may carry a currency sign, `%`, or an attached `k`, `M` or
`B`; other units belong in the title. A dot is always the decimal mark, so `47.994` is about 48.
Where commas do not separate the columns, `12,5` is a decimal and `1,200` a thousand. A comma that
looks like part of a number is refused. The label ends at the first comma. In plain CSV without
spaces, such as `1,200,980`, every comma separates.

### Terminal image preview

`show_image({ path, mode? })` displays one local image to the user. `path` may be absolute or
relative to the current working directory; URLs and network paths are rejected. Supported inputs
are PNG, JPEG, GIF and WebP. APNG is rejected, and animated GIF/WebP show only the first frame.
`mode` is `auto` (default), `ansi` or `ascii`: auto uses Pi's Kitty or iTerm2 graphics when
available and otherwise renders terminal cells; ansi requests color cells (unless color is disabled
by the terminal environment) and ascii forces plain characters. Pi's `showImages` terminal setting
can hide the preview.

A successful preview shows only the image, centered horizontally. Click it or use Pi's tool
expansion key (Ctrl+O by default) to switch between compact and enlarged views. Loading and errors
remain visible. Downsampling averages the covered pixels with alpha weighting to preserve thin
features without color bleeding from transparent pixels. Each color cell shows two by two pixels;
the Linux console and the old Windows console show one by two. Plain ASCII adapts its brightness
ramp to light or dark themes.

Inside Herdr, `auto` uses terminal cells because Herdr advertises Kitty graphics to Pi even when
the outer terminal cannot display them. For a pane with working Kitty support, set
`terminal.images` to `"kitty"` in Pi or launch Pi with `PI_IMAGE_PROTOCOL=kitty` while protocol
detection is automatic. Explicit ANSI and ASCII modes still use cells.
See [Herdr's Windows support](https://herdr.dev/tui/docs/windows-beta/).

Pi's native `read` sends its image attachment to a vision-capable model. When the terminal lacks
reliable native graphics, Persona draws the same attachment in the tool row using the cell renderer
from `show_image`. This works for saved reads even if the original file has moved. When Pi resizes
a PNG and sends it as JPEG, the preview uses the returned JPEG. `terminal.showImages`
controls both previews. Use `show_image` to display an image again or select a specific display mode.

Inside `codemode`, use `image(await tools.read({ path: "page.png" }))`. The nested read has
no separate terminal row. On cell terminals the outer result shows up to six attachments
in order, in one strip up to 12 rows high. Expand the tool row for up to two rows of
three larger previews. Narrow panes or extra attachments get an omission count. This limit
only affects the preview. Pi keeps the saved paths, text and original model-facing attachments.

For automatic Kitty detection in Herdr, Persona temporarily selects cell output for the Pi
TUI so Pi does not also reserve blank rows for native graphics. This affects the whole TUI:
other tools without a cell renderer may show text placeholders instead. No settings are written.
Explicit native protocols still work as described above. To force cells in another terminal,
set `terminal.images` to `false` and leave `terminal.showImages` enabled, or start Pi with
`PI_IMAGE_PROTOCOL=none` while detection is automatic.

`show_image` returns only metadata to the model. A headless call prepares the bounded preview.
This supervisor-only tool follows the active tool grants.

Input is limited to 8 MiB, 16 million source pixels and 16,384 pixels per axis. PNG inspection
accepts at most 4,096 chunks and 256 palette entries. Animated GIF/WebP inspection is limited to
256 frames and 16 million aggregate canvas pixels (canvas width × height × frame count). The display
payload is resized to at most 640×480 for native graphics, with a 160×160 RGBA thumbnail for text
rendering; the compact image shows up to 12 rows and the enlarged image up to 28, both up to 80 columns wide.
These are bounded previews rather than full-resolution image viewing.

### Native codemode

Pi's native `codemode` can call callable pi-persona tools through the normal nested-tool pipeline.
Argument validation and persona permission gates still apply to every inner call; scripts do not
turn a denied tool into an allowed one. Native `model-only` and `hidden` tools are not callable.

Inside a codemode script, `return ALL_TOOLS.map(tool => tool.name)` lists the tools the script
can call in this session. This example reads the implementation of `parse` in a checkout of
pi-persona. Both calls use the current worker or supervisor's tool permissions.

```js
const path = "src/core/pi-compat.ts";
const outline = await tools.code_outline({ path, query: "parse" });
const symbol = outline.symbols.find(s => s.name === "parse" && s.kind === "function");
if (!symbol) return "No matching function in the returned symbols.";
return await tools.read({ path, offset: symbol.startLine, limit: symbol.endLine - symbol.startLine + 1 });
```

Earlier codemode scripts that parsed the formatted string should use `outline.symbols`.
Each symbol has a name, kind, optional container and inclusive 1-based line range.
`returned`, `totalMatches`, `hasMore` and `truncated` describe the selection. The object also
includes `language`, `grammar` and the SHA-256 of the bytes read. Direct tool calls still return
the formatted text to the model. Pi extensions can access the same rows in `details.symbols`.

With Exocom active, `tools.exocom_list({ limit: 8 })` returns a page of peers. Read
`page.peers[i].target` for the qualified address and `page.nextOffset` for the next page, when
present. Scripts that previously parsed the display strings from these two tools can now use
their fields directly.

When both routes are available, Dev prefers a direct tool for a simple read or edit.
For several files or a large table, use codemode to combine calls or compute an aggregate
before returning it to the model. A script that prints every result in full may cost more.
This is advice, not activation: Pi's `codemode` mode and tool grants still decide what is
available. [Measurements and limits](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#codemode-when-does-a-script-pay-for-itself).

`Promise.allSettled()` preserves successful siblings when a call rejects. For both
`bash` and `powershell`, check the settlement **and** the fulfilled value's `exit_code`.
Timeouts and blocked calls reject. A nonzero process exit can still fulfill the promise.
PowerShell normally reports 0 or 1 for the last statement. If the **native program's**
exact return code matters, end with `exit $LASTEXITCODE` immediately after it, before
any logging or formatting. Do not use a previous native exit code to judge a cmdlet.
If the script succeeds but an `edit` or `write` fails or is cancelled, Persona adds a short
status line to the outer result. For example, `#2 edit error` means the second edit/write
started, counting from one and ignoring reads. It lists up to four issues plus an overflow
count, not paths, arguments or error bodies. Check the affected files before retrying.
This does not mark the script failed, roll back siblings, or change values returned inside the
script. Failed scripts already include Pi's call summary. This receipt is independent of nudges.

Apart from status metadata, only printed/returned script output reaches the model. Nested results
do not contribute raw bytes or invisible reminders to pi-persona's context-burn nudges; a successful nested
`delegate`/`council`/`flow` still resets the hand-off streak.
Direct catalog lookups (`models`, `tool_search`, `skill_search`, `optimizer_tool_search`
when installed) neither count as hands-on work nor reset it. A successful native codemode
result gets the same exemption if its observed calls are exclusively catalog or supervision
operations and match Pi's completed call list. Computation alone, mixed work, failures or
incomplete evidence stay on the normal path. Persona never interprets script text to decide
this; it cannot tell what extra computation occurred around a catalog lookup.

Pi identifies calls made through codemode's `ctx.executeTool` with `parentToolCallId`. If a nested
delegation report is relayed with `[BLOCKED]` or `FLAG: UNKNOWN`, only the outer model-visible result
gets the persistence checkpoint and its expandable card. Discarding the report creates no reminder
and never alters the programmatic inner result. See [the nudge contract](./ARCHITECTURE.md#supervision--the-waiting-model)
for the differences between inline (headless) and background reports.

The outer code/result card belongs to Pi, not pi-persona's delegate renderer. Keep bulky details
expandable (`Ctrl+O` by default; `/hotkeys` shows active bindings). `Ctrl+T` toggles thinking blocks
separately. A smaller script output also reduces model context; merely collapsing its card does not.
No replacement sandbox or renderer is required for this integration.

### Worker idle timeouts

`delegate` allows 180 seconds between worker events by default. An hour-long build that reports
progress every minute can finish with that default. A quiet tool call can use up the window while
the underlying job is still running. On timeout the saved diagnostic names any tools observed open.

For a worker expected to be quiet for up to five minutes, for example, set `timeoutMs: 360000`
on that single delegation or on the specific `tasks[]` entry. The extra minute allows for variability.
The other workers keep their own windows. Review partial results and the state of any external job
before deciding whether a failed delegation needs another attempt.

`council` legs take the same window from their roster member: write the member as
`{ agent: verifier, timeoutMs: 900000 }` in `teams.yaml`, or pass it in a council call's `members`
or inline actor param. A bare agent name keeps the 180-second default.

### Structured results

`outputContract` takes a contract **name**, not an inline shape — `/doctor` lists what's installed.
`default` is built in. Bundled files include `defect-review`, `finding` and `findings`.
Naming one that
isn't installed is rejected before any worker
spawns, checked across every task in a parallel batch: `delegate: unknown output contract(s) "x" —
nothing was spawned. Installed contracts: default, defect-review, finding, findings` (the list is capped at 16 names; a
`, …` marker is appended only when more than 16 are installed).

The `findings` contract returns a required `result` string and up to 50 `findings`, each with
a non-empty `file`, a positive integer `line`, `severity` (`low`, `medium`, `high`, `critical`) and
`evidence` of at least 12 characters.
An empty findings array is valid. Shape validation does not prove the factual claim or read the file.

Custom `contracts/<name>.contract.json` files use the same schema recursively: scalar `string`,
`number`, `integer`, `boolean` and `enum`; `object` with `fields`; `array` with `items` and optional
`minItems`/`maxItems`. `required` applies within each containing object. Existing numeric bounds
and `minLength` retain their meaning. Errors identify the exact path, such as `findings[0].line`; a top-level
name that is not an identifier is quoted (`"risk-level"`). A definition with an unsupported property, such
as an unknown top-level key or a bound that does not apply to its field type, is skipped with a load
warning, and naming it is then refused as an unknown contract.
Both engines instruct and validate against a deep-frozen schema pinned at run start.

Definitions are bounded to 65,536 characters, depth 8, 256 field/item schemas and 128 enum values.
Results are bounded to depth 16, 1,024 items per array, 10,000 nodes and 1,048,576 characters in
strings and keys; diagnostics stop at 32 errors, cut each key in a path at 64 characters and the
failure message at 2,000, each followed by `...`. Ordinary undeclared fields remain available;
non-JSON values, hostile keys, cycles and accessors are rejected. No second schema engine or
dependency is involved.

JSON recovery accepts fenced answers and surrounding prose, but never treats an inner object as
a replacement for its invalid outer JSON. Each backward recovery scan inspects at most 64 closing
delimiters, including malformed ones, to bound work on noisy replies.

### Verifying isolated changes

Add a foreground shell command to a single delegate or each relevant `tasks[]` entry:

```json
{
  "agent": "operator",
  "task": "Fix the regression and explain the change",
  "isolation": "worktree",
  "verification": { "command": "npm test", "timeoutMs": 120000 }
}
```

Include the active persona's required `brief` and any parallel ownership declarations as usual.
Verification is also available on `sdk.agent` run specs. It requires worktree isolation, callable
supervisor `bash`, and effective worker `bash` permission; empty grants and exclusions win.
For inherited tools, both the global and project-merged defaults must allow Bash: the supervisor
cannot predict a headless child's trust decision. A project file alone cannot grant the check.
The runtime checks permissions again before executing, after the worker has completed successfully and stopped writing,
and again after capturing the input diff. The command always uses that exact registered worktree
and Pi's configured shell; there is no caller-supplied `cwd`. Commands must stay in the foreground.

With verification requested, an empty or unreadable input patch skips the command and fails the
run. The worker must edit the worktree. A proposed diff in its reply remains readable but is never
applied or substituted for an export. Without verification the text-only fallback still works.
A command that exits zero but prevents export or leaves no complete input file patch intact
also fails the run. This conservative rule can reject a formatter that rewrites every changed
file. Make those edits in the worker and keep the check read-only where possible.

For a completed check with both patches available, the report records the starting commit and
SHA-256 of each Git diff (UTF-8). If the command adds files or changes only part of the patch set,
the command can still pass, but **recheck the export**. Listings and result pages flag the
difference. Equal patches describe only two snapshots, not ignored files, transient writes, test
coverage or the environment. No check is automatically reused.

Read both fields of the runtime observation. `verification.status` reports the command gate;
`verification.exportStatus` reports what survived. A successful worker or command alone is
not an acceptance decision. The archive and live result pages, joined Flow results and
settlement cards distinguish:

| Export status | Meaning |
|---|---|
| `same-patch` | Command passed and the Git patches at input and export had identical hashes. |
| `recheck-required` | Command passed, but the exported patch changed. Review it and run a fresh check before accepting it. |
| `unverified` | No passing check bound to both patches. Inspect the failure or missing evidence. |

#### Check a historical export

From a trusted Git root, use `/agents freshness result:<UUID>` with the exact reference from
`intercom results`. This operator command compares the **current checkout**, including
non-ignored untracked files, with the archived export. It never follows the report's working
directory, applies a patch or reruns the command. The supervisor needs active `intercom`,
`read` and `bash` grants. The result is a snapshot observation:

- **same-snapshot**: HEAD matches the pinned base and the Git patch matches the exported
  patch, not necessarily the patch that went into verification. A recheck remains a recheck.
- **changed**: the base or patch differs. Even committing the same edits changes the base.
- **unknown**: missing, truncated, ambiguous or damaged receipt, insufficient access,
  unsupported Git state, a changing checkout or a comparison limit. Never treat it as a pass.

The comparison requires Git with `--no-lazy-fetch`; it will not silently retry without
that guard. Stable root aliases are allowed, but a retargeted symlink or junction makes
the observation unknown. The Git work is limited to 128 calls and a 30-second budget.

The comparison uses Git's patch representation, not a byte audit of the filesystem. Git
attributes, line endings and ignore rules matter. Two observations cannot rule out concurrent
writes, and neither the receipt nor the comparison establishes coverage or environmental
equivalence.

The run records command, cwd, status, exit code when observed, duration and up to 16,000 output
characters as runtime evidence, separately from the worker's claims. The launch card exposes
the requested command when expanded. The evidence precedes worker prose in the paged terminal
report and is also retained in its canonical record. Listings carry only compact status metadata,
so they do not repeat command output or bypass page limits. No extra log store is created.

A nonzero exit fails the run and retains the worktree and safely exported changes for recovery.
Timeout, cancellation or uncertain process/directory state retain the worktree without exporting
an artifact. This includes losing the worktree's Git registration during patch capture.
Failed workers skip the check. When verification was requested and the worker fails, the
worktree is retained for recovery, except after a provider failure, where it is removed once any diff has
been appended. Verification failure never causes an automatic model
retry. A successful saved continuation keeps the same command and checks permissions again;
changing it requires a new worker. Default timeout is 120 seconds; the explicit range is 1 ms to
one hour. Shell source is limited to 8,192 characters.

This command is part of `delegate`, not a separate host `bash` tool invocation. Extensions that
apply command-specific policy must inspect `verification.command` on the delegate call, just as
they inspect inline source passed to other process tools. Foreground completion is not proof
that a command did not create detached processes, and worktrees are not a filesystem sandbox.
A command that exits while a background process still holds its output (after a 250 ms drain) is an
`error`, not a pass or a failure: the worktree is retained without export, and the result reads
`Worktree verification error (exit N): …`.

### Reading and messaging workers

Open **F9** or `/agents`, select a worker and press Enter. Its current run has a separate
conversation view with user messages, assistant text, reasoning, tool arguments, results and
reported errors. Tool calls and reasoning start compact; click one to expand it, or use `e` /
Pi's configured expand binding (`Ctrl+O` by default) for all blocks. Arrow keys and the mouse
wheel scroll; Page Up/Down move a page, Home goes to the beginning and End follows new output.
Scrolling away from the end holds the reading position while the worker continues. `/` opens
search; `n` and `N` move through matching blocks. `m` switches assistant messages between
Markdown and literal text; tool data stays literal. `i` shows model, effort and cumulative usage.
Escape closes search first, then returns to the same list/group selection.

Collapsed tool and reasoning blocks use at most two visible preview rows, even for long unbroken
output or narrow terminals. Expand or search to inspect the complete retained text. Other compact
literal tool results use up to four preview rows and show an expansion hint when content is hidden.

The **recent workers** group includes retained runs and saved delegate conversations on the
current session branch. After a reload, open a saved worker with Enter to search its retained
turns, including earlier turns of a continued worker. Persona checks the current permissions,
worker configuration and transcript integrity before displaying it. Reading starts no worker
and sends no model request. Strategy legs remain readable while their tree or detail view is open.

Both live and saved views show at most
128 blocks and 96,000 text characters, with 16,000 per text/result and 4,000 for arguments.
Trimming is labelled. Images are placeholders, and recorded edit diffs are read from tool results,
never recomputed against current files. Live chats show the current run. F9 reads a saved chat
from its existing transcript when opened, subject to the [continuation limits](#continuing-a-worker-conversation).
Terminal reports have their own retention. Reading a chat does not add it to model context.

To send a correction without asking the supervisor model, use:

```text
/agents send Copper Check the empty-input case before finishing.
/agents send run-2 Focus on the parser only.
/agents send "Source reader" Summarize the public API.
```

Autocomplete after `/agents send ` lists workers that currently accept messages, using stable
routing IDs with their display names. A typed name must match exactly and uniquely; duplicate
names require the ID. Sending uses the same live steering handle as F9 `s`, with an 8,000-character
limit. The toast confirms acceptance, not that the worker has acted on it. An unavailable worker
is never restarted automatically; continuing a saved worker still uses `delegate { resume, task }`.

### Data retention and cleanup

Before launch Persona checks whether it can read the session's terminal report history. For a requested save (`retain: true`),
worktree delegate or resume, it also checks continuation storage. Ordinary first turns use
a cache: a full cache needs no operator action and produces no transcript quota warning.
Council and Flow check the same report history; workers joined by a script do not start a resumable
lineage. Resuming a worker can grow a transcript without using a new lineage. A warning
is advisory, never a reservation, launch denial or cleanup action. Concurrent activity and
the eventual output size can still change what fits.

In interactive mode the warning appears before launch. The receipt also carries the
warning in `details.storageWarnings`, including on a headless return. Check the actual
settlement for a result reference, memory-only storage or an unavailable continuation.
A delivered message alone proves none of them.


Temporary views and saved work have different owners and deletion rules:

| Data | Limit and cleanup |
|---|---|
| Live run state and F9 chats | The async tracker retains 64 settled runs by default (`PI_PERSONA_ASYNC_RETAIN`), evicting collected results first, then older completions. Running workers are not evicted. Each chat has the bounds above. F9 keeps at most eight reader caches; obsolete attempts and abandoned views are released, and closing F9 releases its reader caches. Native `/new`, `/resume` and `/reload` replace the extension runtime. |
| Worker conversations | Cached and saved turns share admission/settlement limits of 8 MiB per transcript, 64 MiB and 64 lineages per owning session. Cached first turns can rotate out sooner. Continuation is available for at most seven days from the last saved turn. Expired transcripts are cleaned automatically unless still protected (see below). Use `intercom { action: "conversations" }`, then explicitly `forget` the latest run ID to remove its transcript and retained worktree. See [continuation](#continuing-a-worker-conversation). |
| Terminal reports | The newest 128 reports or 8 MiB of serialized results, whichever fits first. New results rotate older ones out of `intercom` without a warning. A council can produce several reports. An old reference can expire; save important results separately. `forget` concerns worker conversations, not reports. |
| Monitor and script logs | Each archive admits at most 64 terminal records / 2 MiB per session. Active processes stop on shutdown; historical entries remain in the owning session. See [log retention](MONITORS.md). |
| Isolated worktrees | Ordinary temporary worktrees are removed after safe export. Continuation and recovery worktrees remain until explicitly discarded, so unapplied changes are not deleted by an age sweep. |
| Telemetry | On activation, a maintenance pass removes eligible owned telemetry older than 30 days by default. Live or unverifiable writer leases protect their data. See [telemetry retention](TELEMETRY.md). |

**Automatic cleanup.** Persona checks the current session on activation, even if you never
delegate again. In the background it also checks other sessions in the same directory and
the default workspace directories under this Pi profile's `sessions/`. The pass repeats
daily while Pi stays open. It doesn't need the original project to be open. No daemon runs
while Pi is closed; the next activation catches up. A custom session directory is
checked whenever you open a session there.

For a closed session, both the last saved turn and the transcript file must be older than
seven days. A live or uncertain writer, pending cleanup, or a retained worktree prevents
deletion. A verified missing temporary checkout no longer blocks cleanup. An unreadable
parent session cannot prove ownership and is **not** permission to delete.
The pass never edits a supervisor session, report or worktree.

**Deleted sessions.** Reports live in Pi's session file, not in separate files. The window limits
retrieval, not disk usage: historical entries stay in the file for usage accounting and are
removed with the session file when you delete it in Pi. Persona removes the worker storage
it leaves behind, run counter included, once nothing in it has changed for seven days. Until
then a session restored from the trash finds its workers. Persona first identifies every
session file in that directory; if one cannot be read, it leaves all unmatched storage there
alone. An active or uncertain writer or an unfamiliar file also stops the deletion. A transcript
whose isolated worktree still exists stays, without the other files beside it.

**Killed processes.** After one day the pass also removes handoff drafts nobody opened,
child prompts whose supervisor process is dead and empty worktree directories. An Exocom
scope that no Pi has joined for seven days goes too; its join code keeps working. An isolated worktree can outlive a crash with no
conversation pointing to it. `/doctor` lists those in the current temporary directory so you
can review their edits and remove them with Git.

A fresh unsaved transcript is removed once its writer is known to have stopped. Failed admission
also releases its temporary lease. When a new worker asks for storage, the store first reclaims
transcripts that can never be resumed: attempts with no recorded run (stopped, timed-out, failed or
aborted workers, and crash leftovers whose lease owner process is gone) and expired lineages without a
retained worktree. A lease held by a live process, including this one, is never touched, nor is
anything when the session history or the session file cannot be read; a transcript with no recorded
run is removed only if the session file on disk does not mention it. This sweep looks at up to
256 directory entries per admission; background maintenance continues through successive batches.
If more space is needed, Persona removes idle cached turns, oldest
first. It never evicts unexpired saved conversations. A storage limit can disable
continuation for a new worker without preventing its task from running.
Transcript quotas do not include retained worktree contents or native session history, and are
per owner rather than a global disk quota across all sessions. A reclaimed expired conversation no longer
appears in the list; an expired one that retains a worktree stays until `forget`.

Removing a native session removes its embedded reports/logs at once and its worker transcripts
after seven quiet days, but not retained worktrees, exports or backups. To delete a transcript
immediately, `forget` it before removing the session. There is no command that purges all of these
different data owners together.

### Supervising running sub-agents — the `intercom` plane

The supervisor's internal communication with children exposes these surfaces. Tree/F9/peek distinguish
queued, running, waiting for supervisor, suspected stalled and terminal runs. Waiting is derived from
a live pending ask on the exact child handle, never inferred from its last activity text:

| Surface | Needs | What you get |
|---|---|---|
| **Observe and control** | any persona | `peek` inspects async sub-agents; `steer` sends a soft correction; `stop` requests cancellation, and `stop { to: "all" }` cancels every running run, `council` and `flow` included (runs already stopping are skipped, never force-cleared in bulk; a slash or mandated run is stopped at shutdown, not by this). The `f9` overlay provides the same controls (`s`, `x`, `X`). Cancelling a worker does not undo existing changes; an unknown id on `result`, `steer` or `stop` returns a miss text listing the known runs |
| **Retrieve** | any persona | `result { to }` returns one retained run payload (`offset`/`limit` page a bounded view without collecting it; `collect: true` acknowledges whole-body collection of a live run); `result { ref, offset, limit }` reads a page of a retained terminal result after reload; `results` lists retained terminal results with immutable refs; `message { messageId }` returns one retained bus message. History is bounded to 256 messages and 256,000 body characters, terminal results to a rolling 128 entries / 8 MiB per session, and retrieval never starts a worker |
| **Worker conversations** | any persona; continuation still requires delegate permission | `conversations` lists saved workers on this branch and their availability; `forget { to }` explicitly deletes the latest worker conversation and any retained worktree, including unapplied changes. Archived reports remain |
| **Message bus** | bus allowed; in-process children also require `coaching: true` | broker-connected children and coached in-process children get `contact_supervisor`, subject to explicit empty tool grants and exclusions; progress appears in results, completions and `peek`, while a blocking `decision` wakes the supervisor for `intercom reply` |
| **Sibling peer comm** | strategy opt-in | `debate` and `pair` members always get one-way `contact_peer`; `map` and `synthesize` add it with `params: { peers: true }` |

`steer` uses a run ID from the delegation receipt. For `send`, copy the live handle from
`list` (for example, `scout#2`). The handle stays usable even if the worker has a long name
or shares a call-sign with another worker. Siblings see the same handle in `contact_peer`.
`reply` needs a pending ask ID; progress messages and settled questions cannot be answered.
For new work on a saved conversation, use `delegate { resume, task }`, not `intercom`.
Passing a worker `task` or `resume` to intercom rejects the call before it acts, even for
an otherwise valid action. A failed steer can suggest continuation of a settled run if the
latest saved turn is available. It never launches a new worker or collects the report.
Use `cursor` for `results` listings and `offset` from the last page's next offset for
a single `result` (live `to` or archived `ref`).
An archived `result` uses its `ref`, shown in the call card. Its compact range is measured in
zero-based UTF-16 offsets (start inclusive, end exclusive), not page numbers. See the
[address table and failure guidance](COLLABORATION.md#supervising-a-leg).

For a `critic-loop` ruling, Intercom shows the review separately from execution:
`Critic review: exhausted · rounds: 2` means the loop ran out of rounds or budget,
not that the operator approved anything. `unverified` indicates a failed leg or
missing verdict. Both can accompany `failed`. See [review outcomes](STRATEGIES.md).
The live result and every saved page carry the observation; saved listings and
pages expose `criticReview` in their summaries even when the body was truncated.
Older records and runs without a strategy outcome omit it.

With [defect tracking](STRATEGIES.md#defect-driven-review), `criticReview.checks`
contains one snapshot per valid review. `open` lists the unresolved IDs at that
round. When available, `ref` points to the critic's report and `draftRef` to the
draft it reviewed. Read either via `intercom { action: "result", ref: "result:…" }`.
Only session-entry references are linked; a missing or memory-only receipt is omitted.
The ordinary retention and ownership limits still apply. The list shows the
last valid open count; result pages show changes by round. A missing or interrupted
last check does not imply a fix.

Periodic unread-message wakes and completion wakes share a 12,000-character delivery bound.
When content is clipped, a retained footer supplies the consumed message IDs for explicit
`intercom message` retrieval within the bus's retention window. A failed host send leaves its
snapshot unread for retry; active questions stay on their separate reply path.

During an interactive tool loop, a `Reports ready` hint can name settled runs before the
idle follow-up. It contains runtime IDs and statuses, not worker output. A batch must finish
first. The supervisor can use `intercom { action: "result", to: "run-1" }` with an announced
ID before dependent work. This is a read of a known result, not a poll. If it does nothing,
the normal follow-up still delivers the reports. The hint is a historical observation, not a
reservation: live IDs remain subject to retention and do not survive reload.

A live result's first page covering its entire body, or an explicit `collect: true`, acknowledges
that result and returns pending non-blocking notes in the same tool response. The note block is
bounded separately, so the result page and its offsets are unchanged. Notes are consumed once and
keep their retrieval IDs; no duplicate completion wake is needed. Partial pages without collection,
archived-reference reads, active asks and later-arriving notes retain their existing behavior.

When supervisor contact is available, an async child's `decision` or `interview` waits for a supervisor reply.
A headless (inline) child posts the question one-way without waiting: the supervisor is parked
in that call and cannot answer. The decision/interview remains unresolved; the child may continue
only independent work already authorized, otherwise it returns a blocked/partial result. A timeout,
disconnection or failure is never permission to invent an answer. Results expose `outcome` as
`reported`, `answered`, `unavailable`, `timed-out`, `cancelled` or `failed`; `delivered` means only
confirmed delivery, not a reply or approval (false can mean unconfirmed). An already-cancelled call
sends nothing. Progress messages remain one-way.

Delegated output is untrusted and is fenced before it reaches the supervisor. Interactive
delegation always runs in the background: continue independent work, and when only children remain, end the turn for
automatic completion follow-ups; never sleep, poll, or arm a `timer` to wait for children or monitors.
Async runs report failures to the supervisor, and a repeated identical failed delegation is stopped by
the runtime ledger before another child is spawned. A run whose model's provider fails at call time (auth,
outage, 5xx) may retry the same model id through a compatible fallback provider when its selection
is unpinned; explicit delegate provider pins remain strict. Strategies instead recover a
model/provider failure once on the current main model, including unavailable saved or pinned choices.
They never substitute a peer's model or search arbitrary providers. Each recovery is visible and both
attempts consume usage/child budget; stop, timeout, contract and infrastructure failures do not retry.

### Continuing a worker conversation

Ordinary delegates cache their first turn for a possible follow-up. When space runs low, the
oldest eligible cached turns go first. If nothing can be freed, the worker still returns its
report without a continuation. No manual cleanup is needed for routine delegation.

To keep a worker for later, ask the supervisor to save it. The supervisor uses
`delegate { agent: "scout", task: "…", retain: true }` (in a batch, set `retain` on the individual
task). A successful resume also promotes a cached worker to saved status. Worktree delegates
and conversations saved before this cache was introduced are protected automatically.
These saves still depend on available storage. Fresh workers inside a flow cannot request retention.

The result gives a run ID when continuation is available. List workers with
`intercom { action: "conversations" }` (temporary turns are marked `cached`), then call:

```text
delegate { resume: "run-1", task: "Check the remaining edge case" }
```

Use the latest run ID for that conversation; the follow-up receives a new run ID. The only other
accepted field is an optional `brief`. A continuation keeps the worker's alias, agent, exact
provider/model and other configuration, and the current delegate permissions, brief requirements,
concurrency limits and interactive/headless behavior are checked again. If the worker rejects the
configuration before its first model request, check `intercom conversations` for the last successful
run ID. When that conversation is still available, restore the matching configuration and resume
that ID. To work under different settings, start a new worker. A changed or unavailable transcript,
a different owning session or branch, or a failed or cancelled worker turn also prevents continuation.

Worker transcripts are native Pi session files alongside the owning supervisor session. They
can contain prompts, tool calls and tool results. Availability is limited to seven days since the
last saved turn. Storage admission and settlement use limits of 8 MiB per transcript, 64 MiB total
and 64 worker lineages per session owner; a transcript can exceed a byte limit while a worker is
running, in which case it cannot be saved for continuation. A fresh, unsaved transcript is removed
once its writer is known to be stopped. Saved unexpired conversations are never evicted at quota; an
expired one is eligible for [automatic cleanup](#data-retention-and-cleanup) unless it retains a worktree. If a
new conversation cannot be stored, its delegation still runs but cannot be continued from that
conversation. Sessionless supervisors likewise run new delegates without saved continuation.

To explicitly discard a conversation, use `intercom { action: "forget", to: "run-1" }` with its
latest run ID. This deletes the worker transcript and its retained isolated worktree, **including
unapplied changes**. Saved terminal reports in `intercom results` remain. A successful resumable
worktree delegate keeps the same isolated checkout and pinned base for its next turn; Persona checks
its ownership and registration before reopening it and refuses a missing or foreign worktree.
Other strategy worktrees keep their normal cleanup behavior.

After Pi compacts the supervisor's branch, Persona includes up to 24 entries for tracked work
alongside Pi's summary, with worker statuses, available result references and pending question IDs.
This works with a custom persona prompt and with Mind active. If the request fails or is aborted,
Persona checks the worker state again on the next attempt. The first successful response consumes
the checkpoint. The saved summary and chat history stay as Pi recorded them.

Any leg that does NOT run in `isolation: worktree` shares the real checkout, so its result may
include a Git status snapshot delta: one `- <path> (<M|A|D|R|?>)` line per observed status change
(capped at 40, `+N more` beyond that). The report explicitly is **not proof that this leg wrote the
paths**: concurrent actors' changes can appear even in a read-only worker's result. Paths outside
the leg's declared `writeSet` remain flagged as an observed scope mismatch, not a proven violation
by that worker. Admission ownership checks remain unchanged.

This is a before/after comparison of path/status codes, not file contents or a private diff. Further
edits to an already-dirty path with the same status can be missed; an empty report does not prove
no writes. The block is omitted when no delta is observed or capture is unavailable. Worktree-isolated
legs instead return their real unified diff. `changeReport` controls this advisory snapshot only.

If an isolated worker's final state cannot be exported, its result names a retained worktree and
the pinned starting commit. The same recovery note is returned for all affected `compete`
candidates, including those that did not win. A worker-provided patch may still be returned with
an explicit warning that it was not verified against the worktree. A retained worktree prevents
automatic provider/main-model retry; the supervisor decides how to recover the partial work.
If the worker already removed or replaced the directory, the result reports it as unavailable;
it does not promise that the missing files can be recovered.

Inspect the reported directory and recover the files or diff you need before removing it. When
Git metadata is intact, compare tracked changes with `git -C "<retained-path>" diff --binary
<base-commit> --` and inspect untracked files separately with `git status`. After recovery,
`git -C "<original-repository>" worktree remove --force "<retained-path>"` removes the temporary
checkout. Persona does not merge it or clean up retained work automatically. Ignored outputs
remain outside the exported artifact contract.

A repeated `intercom stop` can force-settle an unresponsive run before its export finishes; that
explicit forced settlement discards later results. If no recovery notice arrives, use
`git worktree list` in the original repository to locate any retained checkout. This does not
resume the worker or change its stopped status.

The cross-process broker is on by default for child-engine, worktree, and MCP legs. It provides the
same supervisor communication surface over a session-scoped Windows named pipe, or on POSIX a socket in
a private 0700 directory under the OS temp directory (no longer under the agent directory). A child
registers with a one-shot token the supervisor passes in `PI_PERSONA_BUS_TOKEN`; the host, not the child,
decides its label and peer scope, and bounds message and frame sizes.
`PI_PERSONA_BROKER=off` restores the pre-broker child spawn behavior. See the comm-plane contract in
[`ARCHITECTURE.md`](./ARCHITECTURE.md#the-comm-plane-in-practice).

> **MCP in sub-agents.** A normal in-process leg has no MCP connection. Set `mcp: true` in an agent
> definition or delegation task to give it a separate Pi session. Native MCP reads the child profile's
> `mcp.json` (normally `~/.pi/agent/mcp.json`), a trusted project's `.pi/mcp.json`, and servers
> registered by extensions in the child. A child without an effective MCP opt-in, or with a
> supervisor started with `--no-mcp`, runs with native MCP disabled. For OAuth, sign in first
> with `/mcp login <server>` in an interactive Pi session using the same profile, server name and URL.
> If an extension replaces `/mcp`, use that extension's configuration and sign-in command. A backend
> that keys state by a session id must receive that id in the task. A local registration, stdio process, or loopback endpoint does not
> prove local target egress; verify source routing with the executor and canary required by the
> engagement. This is a behavioral boundary, not a network sandbox.

### Identity and Exocom

An unnamed standalone session displays a provisional suffix derived from its session ID.
The model is not asked to name itself before work. The optional `agent_name` tool can set
a handle when requested. The chosen handle is separate from the active
persona and role, is persisted in the session identity entry, and remains across later turns and
persona changes. Once chosen, it is not re-injected into every provider request; the runtime and
session entry remain authoritative. A session joined to Exocom is named with `exocom_name`: `agent_name` is not
offered there and refuses a call. Its call-time capability check also rejects empty, unsafe, generic, or reserved persona/agent names.

If Exocom naming fails, the context hook does not repeat the reminder during that tool loop.
The next user or peer request can prompt Exocom naming again. No failure counts as a chosen name.
Naming needs one tool action, not a recurring prose confirmation. A stable system-level runtime rule
distinguishes skill-prefetch bookkeeping from new user requests; it neither hides updates nor rewrites
conversation history. Routine async status cards are off by default; a positive progress check-in
interval enables them. Stall warnings and observed progress resumes remain durable operator-only
entries, not model wakes or context messages. After updating extension code, use Pi's `/reload` once
delegated work has settled (or restart/resume); `/persona reload` reloads definitions only.

With Exocom active, the corresponding tool is `exocom_name`. The first incoming peer wake can be the
first model turn in an RPC session; the context hook supplies the naming bootstrap for that custom
wake as well as for an ordinary user turn. A chosen Exocom handle updates the live registry while
its session-qualified routing target remains stable across renames. Naming metadata remains callable
when a pending ask permits `exocom_name`, but it does not settle that work ask.

Exocom is a flat, external plane between independent top-level Pi sessions. It provides presence,
fenced postcards, and a durable claim/ask ledger. `--exocom` joins the current workspace; an exact
`--exocom=Ab0T` joins an existing workspace scope from another cwd. The four-character code is a
same-host join reference, not authentication. Foreign members advertise the workspace they can
actually inspect and cannot claim repository-relative paths in another workspace's ledger.

`exocom_status` (a tool, taking no arguments) and `/exocom` (a command, which additionally lists
live peers) both render the same ownership view: your claims, peers' claims, asks waiting on you,
and your own open asks. `/exocom status` is equivalent to `/exocom`; `/exocom help` shows usage.
An inactive plane reports whether it was requested, blocked by persona permissions, or failed to
start when a cause is available. The command does not send messages; use the model-facing tools.
A claim's `write_set` is advisory, not enforced: a supervisor's own
`write`/`edit` call whose path overlaps a PEER's open claim is blocked once with a reason to
coordinate (`exocom_ask`) or claim the path itself; calling the same tool again on the same path is
then allowed through (one warning per claim + normalized path, not a standing lock).

### Exocom collaboration tools

The external plane exposes thirteen call-time-gated tools: `exocom_list`, `exocom_send`,
`exocom_name`, `exocom_claim`, `exocom_ask`, `exocom_answer`, `exocom_wait`,
`exocom_release`, `exocom_progress`, `exocom_status`, `exocom_task`,
`exocom_publish`, and `exocom_profile`. Persona denials still apply during an active session; a
foreign-workspace member does not receive usable `exocom_claim` access.

| Tool | Contract |
|---|---|
| `exocom_list`, `exocom_send`, `exocom_name` | Discover session-qualified targets, send a one-way postcard, or set this session's display handle. A rename does not change the routing identity. |
| `exocom_claim`, `exocom_release`, `exocom_progress`, `exocom_status` | Declare advisory repository-relative ownership, release it, add progress, or inspect current ledger state. Claims do not enforce OS-level write access. |
| `exocom_ask`, `exocom_answer`, `exocom_wait` | Ask a peer, answer an incoming question (`ok: false` declines it, with the reason as `evidence`), or collect a reply. A pending wait can wake a session while it is open. In headless `pi -p`, report the answer as pending if the turn finishes first. |
| `exocom_task` | Create a voluntary task (creation does not launch a worker), take it, report progress, finish it as `done` or `abandoned`, offer it, or inspect retained tasks. Use `list` then `get` for full details. `offer` sends an optional invitation for an open task to a peer or the pool; it expires after one hour by default and at most 24 hours, and never creates an ask or an obligation to answer. |
| `exocom_publish` | Share an explicit bounded evidence excerpt for a task, discover titles/message ids by `work_key`, and retrieve one excerpt by `msg_id`. This does not expose an `intercom` terminal-result archive. |
| `exocom_profile` | Read, set or clear this session's self-reported capability labels and availability. Up to eight labels of 48 characters each; availability is `available`, `busy`, `away` or unknown. It never grants permission or verifies skill. |

`exocom_task list` is discovery: omit `work_key` and `task_id`, then use the returned identifiers for
`get` or a task action. Summary pages default to 10 rows; `detail: true` defaults to 5, and an
explicit detailed limit above 5 is rejected. `exocom_task create` returns `task_id`, which equals
the creation message id. Carry it with `work_key` for take/progress/finish/offer and evidence
publication; the key alone is only a lookup name and can be reused after retention. Write-set pickup
and claim are committed atomically under the ledger lock. Read-only tasks can be taken from another
workspace scope. A task whose owner leaves becomes stale and cannot be taken over automatically.
Detailed paths are available through `exocom_task({ action: "get", work_key, task_id })`;
paginated list summaries may clip the write set.

While an incoming ask is pending, allowed actions are `exocom_answer`, `exocom_name`, status, explicit
collaboration reads (`exocom_task` list/get, `exocom_publish` read, `exocom_profile` get), and
read-only filesystem tools. Profile edits and other mutations wait until the ask is settled. Identity
metadata does not settle it. Task, offer and evidence records are each capped at 64 and share a
128 KiB state budget; terminal or stale tasks and expired offers are retained for up to an hour,
while evidence is retained for up to an hour after publication. Active tasks remain while their owner
lease is live. See the [cross-session collaboration guide](./COLLABORATION.md) for workflows and
bounded examples.

## Configuration and data

Personas and agents are Markdown files with YAML frontmatter. Teams, contracts, and presets
are data files. Discovery precedence is builtin < user `~/.pi/agent/persona` < trusted project
`.pi/`. When Pi declines project trust, these workspace definitions are skipped and discovery uses
the remaining catalog sources. Personas and agents load from the user and project agent folders.
Bundled persona and agent files are seed sources. Frontmatter is a single-line YAML subset: a block scalar (`key: |` or `key: >`)
is not supported, and a file that uses one is skipped with a warning naming it. An `orchestration.mode`
that is not `solo`, `parallel`, `pipeline` or `strategy` skips the persona the same way instead of
running it as `solo`. At load, names and labels lose terminal control sequences, are folded to one
line with compatibility characters normalized, and are cut at 80 characters.
A fresh install has no installed personas until `/persona seed`,
`/persona restore`, or opt-in first-run seeding installs them. With none installed, F8, `/doctor` and
`/persona list` all point to `/persona seed`. Seeding does not select a persona.
Without a selection, including after `/persona off`, the model can still see the installed,
authorized roster, call conventions, evidence and delivery rules. It decides whether to
delegate. Switching off removes the persona's method and restrictions, not host exclusions,
permission checks or tool feedback.

| Definition | Location | Purpose |
|---|---|---|
| Persona | `personas/*.md` or installed `agents/*.md` with `persona: true` | supervisor prompt, capabilities, delegation, council, orchestration, and coaching |
| Agent | `agents/*.md` or project `.pi/agents/*.md` | worker prompt, optional tools/model/isolation/MCP/writeSet |
| Team | `teams.yaml` | named roster of bare agent names or inline `{ agent, role, model, skills, timeoutMs }` members |
| Contract | `contracts/*.contract.json` | structured output fields requested by name and pinned per run |
| Preset | `presets/*.preset.json` | reusable council strategy, roster, and parameter bundle |

A definition that cannot be loaded is never dropped silently. An unreadable definitions folder or file,
a malformed `teams.yaml`, preset or contract, and a persona `council.preset` naming no installed preset
are each reported in the startup notice and `/doctor`; the rest of the layers still load, so a broken
project `teams.yaml` leaves the builtin and user teams in place.

### Checking a persona draft

The optional [authoring skill](../skills/persona-authoring/SKILL.md) uses the same
Markdown as installed definitions. Stage a new `*.persona.md` file **outside** all
discovery directories. A successful direct `write` returns a `[pi-persona] Draft check:`
note on the submitted text. This is feedback after the staging write, **not** a save
guard. The suffix does not make a file invisible inside a catalog.

Checks include the supervisor marker, name and label conflicts (including command words),
ignored fields, permission shapes, workers excluded by the draft's `delegate` rules
or the active delegation default,
a council or mandatory run with delegation explicitly disabled, and catalog references. A judge needs at least two candidates.
With `defects: true`, critic-loop accepts 1–8 integer rounds. A blank critic falls back to
the second roster member, then the default critic. For `map`, unknown `params.ownership`
values fall back to `off`; the preview flags them. Use a flat list of selectors:
`deny: [write, edit, bash]`, not `deny: [write, [edit, bash]]`. The latter leaves
`edit` and `bash` available. Quote a literal name that begins with a bracket or brace.
Names like `review[EU]` stay literal, as do the spaces in `" write "`, which does not
deny `write`. At most five issues are shown. Recheck after corrections. No path is opened by
the check; it neither installs nor activates anything. Edits, shell commands and nested
tool calls do not produce this receipt. Check the actual destination, project trust,
authorization, model and skill availability separately. Reload definitions after changing
dependencies. A clean preview is not a successful run or an access grant.

### Persona prompt

A persona's body joins Pi's system prompt as the `persona` section, after Pi's project context,
skills and working directory. With `systemPromptMode: replace` the body instead opens the prompt,
the way a `SYSTEM.md` does: Pi's default preamble, tool list, rules and docs give way, and the
project context, skills, working directory and every other section stay. A blank body changes
nothing. pi-persona's own guidance, session start, delegation brief and Exocom peers follow as
`persona_*` sections, and Pi's builtin sections (such as `codemode` and `mcp_servers`) are never
removed. See [the supervisor prompt](ARCHITECTURE.md#the-supervisor-prompt--pi-sections-never-a-replacement).

### Initial persona

Add `piPersona.defaultPersona` to the project's `.pi/settings.json` to select an installed persona
at startup. Keep any other keys already in that file.

```json
{
  "piPersona": { "defaultPersona": "dev" }
}
```

Pi applies its project trust rules to `.pi/settings.json` and merges trusted project settings over
native user settings in `<agentDir>/settings.json`. With `--no-approve`, Pi ignores project settings
and the native user value can still apply. The session's working directory selects the project,
including when you resume a session from another workspace.

Pi treats `.pi/settings.json` as a resource that requires a trust decision. A directory such
as `.pi/agents` on its own does not trigger a prompt. In that case Pi can consider the workspace
trusted, and a workspace definition with the same name as a globally selected persona can take
precedence. Use `--no-approve` to exclude the workspace catalog for a run.

For ordinary startup, Persona checks these sources in order. A [handoff](#handoff-to-a-fresh-session)
uses its reviewed selection for the new session instead.

1. A nonblank `--persona <name>`.
2. A nonblank `PI_PERSONA_DEFAULT` from the activation environment.
3. The effective native `piPersona.defaultPersona` supplied by Pi.
4. `preferences.defaultPersona` in `<agentDir>/persona/settings.json`, editable via `/persona-settings`.
5. `lastPersona` in that profile when persistence is enabled.

The merged `piPersona` section may be absent, empty, or contain only a nonblank string
`defaultPersona`. Persona trims surrounding whitespace. An absent or empty section supplies no
selection. An invalid section warns and falls through when Persona reaches it. An unavailable
persona name leaves Persona off and reports the available names. An unknown CLI name is reported
as an error. Pi handles diagnostics for unreadable or malformed native settings files.

A defined but blank `PI_PERSONA_DEFAULT` supplies no name and still overrides the saved Persona
profile default. Unset the variable to use that saved preference again.

Selection runs on startup, native `/new`, `/resume`, and `/reload`, using the settings Pi supplied
for that session. `/persona reload` refreshes definitions. Use F8 or `/persona <name>` to switch
immediately. The command tries the exact name first, then a unique display label. A label
cannot select a definition under a name omitted for a persona/agent collision. If more than
one label matches, the selection stays unchanged. Use the name in parentheses in `/persona list`.
Automatic selection never writes `lastPersona`. With persistence enabled, a manual
switch updates the remembered name and a configured default still takes precedence at startup.
Set `persist` to `false` in `/persona-settings` to keep manual switches session-local. The selected
persona uses its usual tool grants and model settings.

### Target mode

`/target` is an explicit, interactive supervisor command (TUI or RPC). It uses the
current model, tools, persona and approvals. It does not select a provider, raise the reasoning
effort or add a judge. It does not register `/goal`. If another extension advertises `/goal`,
Persona declines to start a target instead of running two loops. Don't combine independent
continuation schedulers under other names either.

```text
/target Compare the three candidates and cite one primary source for each.
/target --extra 2 --check "npm run test:unit" Fix the regression and keep the API stable.
/target status
/target pause
/target resume
/target clear
```

Start one objective at a time, from idle. `/target` alone shows the status. Pause or clear
stops **target continuations**, not the current tool, worker, or a separately requested alarm.
Use Esc to interrupt the current run or F9 for a worker. Resume is an explicit new request on the
original model and persona, with a fresh allowance. Clear before replacing an unfinished objective.
A new input, manual shell command, or persona/model change pauses pursuit. A branch switch,
reload, new session or shutdown discards it. History stays in the session; there is no automatic
replay or background work after restart initiated by Target mode.

- `--extra N` permits 0–5 extra decisions to continue (default 1) per start or resume. Zero
  observes without continuing. It does **not** cap tool steps, tokens, cost, retries or the normal
  delivery of worker results. Extra requests use the same provider and can incur charges.
  Use steering for an urgent change of direction. On Pi 1.12.0, a follow-up queued at the
  final boundary after a terminating tool can arrive **after** another native request on the tool
  result. That request can cost tokens and use tools even with Target paused and zero extras spent.
- The objective is at most 4,096 characters. Prefix it with `-- ` to use a reserved word such as
  `status` literally. The optional check is one literal Bash command of at most 1,024 characters
  in single or double quotes (use the opposite quote inside). Choose a safe, repeatable check.
  The command is visible to the model. Never include a secret.
- For a check, the supervisor must invoke the exact command using **direct native Bash**.
  Codemode-only or hidden Bash cannot qualify. Prefer a separate final call. Only native
  `read`, `grep`, `find` and `ls` may run alongside or after it without invalidating the result.
  A worker report, nested tool, different command or printed exit code cannot verify it.
- A normal answer stops pursuit once pending workers have reported. No special text is required.
  **Reported** means an answer arrived without a check, even if it is a question or a blocker.
  **Passed** means the observed command exited 0 and the run settled with an answer. Neither
  verdict proves the objective, the adequacy of the tests or the state after external edits.
  A missing, denied, interrupted or failed check cannot pass. A failure alone never retries.
- If allowed, the supervisor can call the model-only `target_continue` **alone** instead of
  answering. It requests a fresh look at unfinished, actionable work. It cannot run commands
  or grant permissions. It needs budget and a new observation: a distinct successful tool
  call/result, a new worker report or an initial check exit 1–125. Repeating the same observation
  or check alone cannot buy another round. A reminder added to a repeated read is not new work.
  After an ordinary error, a new successful observation can still earn an extra. If Codemode
  reports a failed edit, inspect the affected file rather than relying on the script's success.
  Denied calls and interrupted checks are not ordinary failures. A refused or vetoed request can
  leave the target **paused** with no final answer; inspect the status and resume explicitly.
- **Waiting** means a supervisor worker report is outstanding. Its usual notification wakes
  the session. Private maintenance, unrelated alarms and peer messages do not keep an answer
  open. Other session work can still prevent a new start or extra. No timer is created.
- **Starting** means Pi has not confirmed the prompt yet. In RPC a handled slash command is
  not a start or completion receipt. If another extension intercepts the prompt or Pi rejects
  it, status can remain **starting**. Inspect the host error, then pause or clear; nothing
  is resent automatically. Observe notifications and `agent_settled`. Not for `pi -p`.

### Handoff to a fresh session

Use `/compact` to stay in the same conversation, `/new` to start empty, or **`/handoff [goal]`**
to carry one reviewed prompt into a new session. For example:

```text
/handoff Recheck the KIT-382 exception against r18. Do not publish.
```

1. In a saved terminal session, finish pending work first. Check F9 for workers, timers,
   monitors and scripts. Pending messages, questions or active work can block the switch.
2. Confirm one potentially billable request to the displayed session model. No tools,
   provider fallback or separate worker. With no goal, the model chooses the length and
   structure needed to carry work across phases. It should preserve the reasons for decisions,
   completed investigations, failures, corrections, evidence and open questions. An explicit
   goal narrows the scope. There is no word target.
3. Review the plain-text notes. Correct missing constraints and stale evidence; remove anything
   private. **Ctrl+X** (Pi's `app.message.copy` binding) copies the entire current draft,
   including off-screen edits and expanded pastes. It does not submit or close the review.
   The title shows your configured shortcut. Esc cancels; you can copy and then cancel.
   **Submitting the local preview opens the new session, not a model turn.**
4. Check the draft and send it yourself when ready. A local handoff keeps the active persona,
   provider, model and effort when available, even if remembering the last persona is off.
   If Pi cannot restore the selection, check the warning before submitting. The draft stays
   in the editor, not in message history. Use `/resume` for the original session. Cancelling
   the review does not undo the generation request.

The source is Pi's active branch projection, including context edits, not the raw session archive.
Short histories keep all eligible text. Longer ones can use up to 128,000 UTF-16 units of excerpts,
reduced for smaller model windows, plus instructions and an optional goal (2,000 units). The dialog
shows the request text size before generation. More history can cost more. The selector protects the
compaction summary, recent user turns and up to three earlier matches for goal terms, then samples
requests and replies across the timeline. Excerpts can omit details; compaction may already have
lost others. The command skips Pi's automatic file inventories and does not
copy raw tool calls, results, thinking, images, system or extension messages. **This isn't
secret detection**: dialogue and summaries can themselves quote sensitive material. Decline
the first confirmation if the selected provider should not receive those excerpts.

In a trusted project with active `read` and `bash` grants, a local Git status observation
adds branch, revision and change counts to the preview **after** generation. No file list or
diff. Renames count as separate paths, untracked directories can count as one, submodules are
excluded, and unavailable status is unknown. Recheck before relying on it. The draft must fit
32,000 units and cannot begin with a slash or shell command. Generation is bounded by the model
and at most 8,192 output tokens. No previous authorization transfers.

The new session loads its own tools, permissions and project instructions. The handoff does
not copy session notes, worker conversations, live handles, codemode storage or transcripts. Mind is optional; its persistent
facts may still apply. This command neither reads nor writes Mind's saved handoffs.
If another extension registers the same command, resolve the collision before using it.

### Independent Pi windows

A goal can request one separate Pi while keeping the source open:

> /handoff Focus on issue KIT-382. Open a separate Pi with Dev, openai/gpt-6-luna high.

The same single generation request and editable review apply. The model interprets your goal.
Check the proposed task against the original request, especially constraints like “do not publish”.
Confirm the persona, provider/model, effort and directory. Omitted choices inherit this session's
values. If you ask it to start work, **Unsent draft** is still the default. Choose **Submit now**
to start a new, potentially billable turn. Cancel if the proposed task or destination is wrong.

To share the current [Exocom](COLLABORATION.md) group, ask to join it explicitly. The source
must already be connected. You can name another existing directory, including a worktree you
prepared yourself. In the same directory, both sessions see uncommitted changes. This command
does not create a branch, copy files or supervise the new Pi as a worker.

Use a trusted source with `read` and `bash`, and a configured Pi profile rather than one-off CLI
resources. The launcher looks for WezTerm or Windows Terminal on Windows, GNOME Terminal or
WezTerm on Linux, and WezTerm on macOS. The reviewed prompt goes in a one-use file under
`<agentDir>/persona`, not on the command line. It expires after two minutes; a crash can leave
an expired file. Check the destination window: a terminal launch does not confirm execution.
A mismatch in persona, model, effort or requested Exocom group leaves an unsent draft instead.

### Unified pi-persona settings

`/persona-settings` opens pi-persona's own settings editor in the TUI or RPC UI. It is a separate
extension command; it does not replace Pi's native `/settings` or edit native Pi preferences such
as compaction. The TUI is a filterable page drawn in the same window frame as F9, centred in the
editor area and leaving Pi's footer visible (`/` for a titled filter field, `r` to reset the selected
saved override, `m` for model assignments, `d` for diagnostics); the RPC UI offers the same
settings, model, and diagnostics flows. `/persona-settings show` emits a read-only report and is
available in headless sessions.

Persona stores its profile in `<agentDir>/persona/settings.json` (normally
`~/.pi/agent/persona/settings.json`). Its version-1 top-level shape is:

```json
{
  "version": 1,
  "preferences": { "engine": "inproc", "nudge": true },
  "personas": { "dev": { "models": { "reviewer": "provider/model-id" } } },
  "lastPersona": "dev"
}
```

`preferences` contains the public extension settings; `personas.<name>.models` preserves
provider-qualified model assignments, and `lastPersona` remembers the selection when
`PI_PERSONA_PERSIST` is enabled. The preference registry groups scalar settings as follows; the
Context group is currently unavailable pending host qualification:

| Group | Preference IDs |
|---|---|
| Discovery | `extraDirs`, `seed` |
| Startup | `defaultPersona`, `persist` |
| Interface | `keybinding` |
| Delegation | `delegateDefaultAllow`, `childThinking`, `engine`, `peekEveryMs`, `checkInEveryMs`, `agentHardTimeoutMs`, `agentStartupTimeoutMs`, `nudge`, `asyncRetain`, `ledgerV2`, `changeReport` |
| Collaboration | `broker`, `exocom` |
| Context (unavailable) | `idleCompaction`, `idleCompactionMinutes`, `idleCompactionThresholdPercent` |
| Mind (when loaded) | `mindCapture` (`auto`/`prompt`/`off`), `mindNudge` |
| Flow (when loaded) | `flowEnabled`, `flowPort`, `flowIdleMs` |

`disabled` and the storage path are not editable preferences. Model assignments remain scoped by
persona owner, rather than being promoted into global preferences.
See [initial persona](#initial-persona) for the selection order across Pi and Persona settings.
`selectionRevision` is internal metadata in the same file: explicit persona-selection gestures
increment it, while model/preference edits leave it unchanged. Companion readers can therefore
distinguish a re-selection from an unrelated settings save without following whole-file timestamps.
The editor never reloads Pi automatically. Scalar preferences load on extension activation, including
a Pi restart, native `/reload` or native session replacement. `/persona reload` reloads persona
definitions. The panel shows when a saved value is pending reload. The existing resolver reads model
assignments for future runs and leaves running workers with their original assignments.

**Idle compaction is blocked on the current Pi host.** The Context group retains its configuration
and reports why it cannot be activated. Its agreed defaults are off, 15 minutes idle and known
current context occupancy strictly above 40%, with at most one attempt per idle episode. Neither
saved preferences nor environment values enable it while blocked; the scheduler and its input and
compaction hooks are not installed. Restarting, reloading or updating Pi alone does not remove this
gate. A future Persona update must first qualify the upstream fix and integration scenarios.
Pi's own compaction settings and manual `/compact` retain their existing behavior.

**Compact earlier during a long tool loop.** Pi checks whether estimated context exceeds
the model window minus `compaction.reserveTokens` (default 16,384). This is a fixed reserve,
not a percentage. In Pi's `settings.json`, set `compaction.modelOverrides["provider/modelId"].reserveTokens`
for the exact model. For example, with a 200,000-token window, reserving 40,001 triggers at
160,000 estimated tokens (80%). Recalculate if the window changes. Leave headroom for large
tool results: Pi's estimate and the provider's limit can differ. This is native auto-compaction,
not Persona's idle scheduler.

Mind and Flow report their supported settings through Pi's public event bus; the panel does not import
or require either plugin. Their preferences live in the same `preferences` object above, not in new
plugin configuration files. Skill Optimizer remains independent. Absent companions do not expose
nonfunctional controls. Updated companion versions are needed to contribute settings to this panel.

`flowEnabled` controls default dashboard attachment; `--no-flow` still opts out for one run.
`flowPort` is the desired port for the next shared service start, not a command to move an existing
service. `flowIdleMs` is the advanced shared-service idle grace (50–60000 ms): it applies only with
no Pi registrations **and** no browser SSE clients. Saving it never restarts another Pi's service.

Explicit public `PI_PERSONA_*` environment values retain startup precedence over saved preferences.
The panel marks an environment-controlled setting as locked; resetting its saved value only removes
that saved override and does not defeat the environment. `PI_PERSONA_DISABLE` is an internal
process guard and is not an editable setting.

When no canonical `settings.json` exists, startup imports the retired `config.json` model store and
`state.json` persona state (or the path supplied by `PI_PERSONA_STATE_FILE`) once. Successfully
migrated, unchanged legacy files are archived as `<file>.migrated`; if validation, safe archival, or
concurrency checks fail, the legacy source is kept and a warning is reported. Once `settings.json`
exists, it is the only active store: legacy files are not dual-read. An invalid or unsafe canonical
file is reported rather than overwritten. `PI_PERSONA_STATE_FILE` now only selects a legacy state
file to import when the canonical file does not yet exist; it does not move or redirect active
settings storage.

The model editor asks you to choose an owner persona and then its current or a named council
profile; it never activates that persona. It lists the roster and strategy-declared auxiliary
participants using the runtime model precedence described below. The searchable model picker uses
Pi's currently available provider-qualified models; opening the editor does not refresh provider
catalogs, and refresh is an explicit action. Saving or removing an assignment affects future runs.
Reset removes only that saved key (`null` in a settings patch), revealing lower-precedence sources
such as a bare agent assignment; inline model pins remain read-only. “Other saved assignments” lets
you remove keys outside the selected profile without exposing unsafe legacy key text.

In the TUI, the picker is an overlay in the same window frame as F9 (title, a titled `Search` field
with the match count, the list, a rule and the key legend) wherever it opens, and its list uses the
rows the window has. Its search field is Pi's native editable input (including paste, cursor
movement and pointer placement).
Search matches model names, IDs and providers; an exact qualified reference takes precedence. The
participant's current eligible model is selected initially and marked separately from the session
provider indicator. Editing the query keeps the selected model while it still matches. Rows retain
the qualified reference and show context, reasoning and vision hints when supplied by the same host
catalog snapshot; missing metadata is not inferred. Pending settings choices are reflected when a
picker is reopened, and an unresolved pending reset is not presented as an active model. RPC keeps
its native selection dialog. These are presentation changes only: eligibility, provider pins,
refresh policy and the `models` tool's substring search are unchanged. No favorites or recents are
stored.

The existing `/persona models [council-persona]` shortcut remains available for the active caller.
It refreshes the model catalog before editing, and a named council profile does not change which
persona owns the saved assignments. Use the Models action in `/persona-settings` when you need to
choose the owner explicitly.

#### Companion settings adapter contract

The optional synchronous bus channel `pi-persona:settings:collect:v1` receives
`{ add(id, values) }`. A loaded supervisor companion responds with `add("mind", { mindCapture,
mindNudge })` or `add("flow", { flowEnabled, flowPort, flowIdleMs })`, using its current startup
snapshot. Current Mind's `auto` mode captures direct cues as active-branch session notes, not durable
persona/shared facts; durable `remember` calls must name their destination explicitly. Each companion
may report a supported subset. Persona validates ownership/types against the same
registry used by the editor and displays only reported fields; an unrelated plugin cannot contribute
an optimizer or native Pi setting through this channel. Contributors must not read credentials,
refresh providers, write files, wake the model or start a service in response to collection.

Persona alone patches the canonical settings file; companions read their own known fields and
preserve their standalone operation and environment overrides. They must release/re-arm their
listener with the owning extension lifecycle. Add a new control by updating registry metadata,
validation, the owning consumer and contract tests—not by adding another settings writer.

`tools` accepts an allowlist such as `[read, grep]`, an `allow`/`deny` object, or `[]` for no tools.
Each array element is one trimmed tool name or `*` pattern. Put separate names in separate elements.
Persona checks dynamic worker grant patterns against its current allow and deny rules, including names a worker
could register later. If a complex pattern cannot be checked within the grant limit, list the required names explicitly.
Use the `deny` field to remove tools. Worker allowlists reject Pi's `+name`/`-name` default-tool modifiers. Omit `tools` to
inherit the session tool set. `model`, `isolation: worktree`,
`mcp: true`, `writeSet` (a list of repository-relative paths the agent alone writes, inherited by
write-capable delegate legs that name none), and `purpose` are optional agent metadata. The body is the agent prompt. Inline roster
members specialise one agent with a role, model, or skills without requiring another agent file.

### Multi-agent quick start

Follow the [installation instructions](../README.md#quick-start), then start a coding supervisor:

```bash
pi --persona dev
```

Delegate a bounded task with the complete brief that Dev requires:

```js
delegate({
  agent: "scout", name: "Login-Trace", task: "Inspect the login flow and report the root cause.",
  brief: {
    objective: "Explain the login failure with code evidence",
    scopeRoe: "Read this repository only; do not contact external systems",
    position: "Start from the current checkout and its existing tests",
    constraints: ["Do not modify files"],
    requiredArtifacts: ["File and line references, with a suggested minimal fix"],
    stopConditions: ["Stop after finding the cause or report the missing evidence"]
  }
})
// The call returns a run id at once: end the turn. The completion arrives as a follow-up;
// `intercom result { to }` fetches a settled run, and peek/steer/stop are for when the user asks.
```

For independent Pi processes, open the same workspace in two terminals with `pi --exocom` and use
the qualified target returned by `exocom_list`:

```js
exocom_name({ name: "<invented from the current task>" })
exocom_list({})
exocom_send({ target: "<qualified target from exocom_list>", message: "Review the API boundary and send back concrete risks." })

exocom_claim({ work_key: "api-review", write_set: ["src/api"], slice: "Review and fix the API boundary" })
exocom_ask({ target: "<qualified target>", work_key: "api-review", question: "Is the transport contract safe to change?" })
exocom_wait({ work_key: "api-review", ask_id: "<ask_id returned above>" })
exocom_answer({ work_key: "api-review", ask_id: "<received ask_id>", ok: true, evidence: "Tests and file references" })
exocom_release({ work_key: "api-review" })
```

### Recipes

Everything in these examples is data. Drop files into the discovery locations above and switch
personas with `f8`. A brand-new strategy shape is the only case that requires a source file.

**Opportunistic delegation** — a simple persona with no orchestration block:

```markdown
<!-- .pi/agents/my-researcher.md -->
---
name: my-researcher
persona: true
---
You research thoroughly. For independent sub-questions, fan out `scout` sub-agents in ONE
`delegate` call (`tasks: [...]`), each with a disjoint scope, then synthesise their findings.
```

**A review council and a per-call override** — `council:` is the persona default; the tool can
override it for one call without editing the file:

```yaml
# teams.yaml — one reviewer agent, four lens roles
review:
  - { agent: reviewer, role: "Focus ONLY on the CORRECTNESS lens" }
  - { agent: reviewer, role: "Focus ONLY on the SECURITY lens" }
  - { agent: reviewer, role: "Focus ONLY on the PERFORMANCE lens" }
  - { agent: reviewer, role: "Focus ONLY on the TESTS lens" }
```

```markdown
<!-- .pi/agents/myaudit.md -->
---
name: myaudit
persona: true
council: { strategy: synthesize, roster: review, params: { synthesizer: reviewer, peers: true } }
---
Convene the council before sign-off, then apply its merged findings yourself.
```

```js
// one-off: run this decision as a debate over the same roster — no file edit
council({ question: "cache this or recompute?", strategy: "debate", roster: "review", params: { bestOf: 2 } })
```

The tool advertises a question-only call only when the default group and settings pass
its discovery checks. If the panel is unavailable or too small, supply a permitted roster
or members. Only the seats used by that method must be eligible for the default;
for example, explicit generator and critic settings replace those roster positions.
The team list still shows complete teams only. Method-specific team hints describe
a switch; repeating the profile's method keeps its panel. For example, switching
from `critic-loop` to `debate` selects `magi`, while switching to `fanout` keeps the
panel unless you name a replacement. A bad strategy or parameter can be overridden
on the call. When both settings and panel need attention, the hint names
both. A malformed `members:` block is rejected before overrides: correct the definition or borrow another
configured council. These hints do not authorize a launch or guarantee a result.

A one-off group can be composed without editing a team file. The external arbiter is also an
agent specification, independent of the panel:

```js
council({
  question: "Choose between these designs; prioritize correctness and operational cost.",
  strategy: "judge",
  members: [
    { agent: "reviewer", role: "Evaluate correctness and failure boundaries." },
    { agent: "reviewer", role: "Evaluate operating cost and maintainability." }
  ],
  params: { judge: { agent: "reviewer", role: "Choose impartially from the anonymised options." } }
})
```

`members` overrides the named roster for this invocation only. Roles/skills do not grant tools or
bypass capability gates. Model selection covers roster members and declared auxiliary actors such
as `judge` and `synthesizer`; supported agent-valued params accept inline member specs too. Model
precedence is inline `model`, saved role assignment, saved agent assignment, agent frontmatter,
then the session model (`src/persona/model-participants.ts`).

With an active persona, UI, and at least two configured models, unassigned participants can be
picked and saved for the active persona, even when borrowing another persona's council profile.
Dismissing a picker suppresses another prompt for that participant during the session, not for
later teams with different participants. Headless runs never prompt.

Run `/persona models` to explicitly reselect the active council's models, or `/persona models magi`
to edit the MAGI panel while keeping another supervisor active. The optional name selects an
installed council persona, not a strategy or team. The command refreshes the host catalog first,
then offers each editable participant, including previously dismissed choices and saved or agent
defaults. One available model is enough for this explicit edit. Choices are saved under the **active
caller's** persona, just as for `council({ persona: "magi" })`; it never activates the borrowed
profile. Cancelled choices, unrelated assignments and other personas remain unchanged. Inline
`members[].model` pins still win and are not editable here. TUI/RPC UI is required; no model call
is made. Changes apply to future runs, not workers already running. `/persona magi` still switches
the supervisor; `/persona reload` reloads definitions without resetting saved models.
Refresh is bounded to 20 seconds cooperatively; provider errors, cancellation, or a persona/session
change cancel the edit without replacing assignments. The list uses the host's refreshed availability,
not every model in its catalog.

An unavailable choice is not overwritten: a provider or unknown-model failure may recover once
on the main model, with the switch reported and both attempts accounted. This does not relax
ordinary delegate provider pins. The MAGI persona retains its canonical core team; the Judge
persona retains impartial arbitration. Other personas choose whichever strategy fits the task.
The exact Pi diagnostic `No API key found for <provider>` counts as a provider failure in both
engines, so it can use this same bounded recovery. If the main model is the failing model too,
recovery cannot help: use `/login` or change `/model`, then reselect with `/persona models`.

**A delegation policy on any persona** — fields are generic and are never keyed to a persona name.
The runtime rejects incomplete briefs before a model call, supplies a missing contract, rejects
overlapping or missing ownership for parallel writers, and refuses a declared verifier that would
start before or beside a material writer in the same call or while a mutating background run is in
flight. The reverse order is also checked: if a declared verifier is still active, even with no
write access, a new material writer must wait. Verify again after any later edits.
Ownership holds across calls too: a `delegate` writer requested while earlier writers still run
must declare a valid `writeSet` disjoint from theirs, and none starts beside a running writer that declared
none (a tracked `council` run counts as such a writer). The check runs when `delegate` launches a
writer, from the model or from a flow's script: launching a `council` or `flow` is not itself checked against live writers. `isolation: worktree`
does not relax ownership: an isolated leg is still classed as a writer, since its exported changes target the same tree. The rejection names
the conflicting run ids; readers are never blocked. Only `read`, `grep`, `find`, `ls`, and the source-read-only `code_outline` count as read-only; shell-capable, MCP-enabled, and
unknown toolsets fail closed as writers. `writeSet` is a scheduling contract, not an OS sandbox.
Ownership checks cover the tasks admitted by `maxChildren`; a dropped task cannot create a false
parallel-write conflict. A verifier omitted by that limit still rejects the batch, rather than silently
removing its promised verification. Missing ownership produces a compact actionable rejection card:
declare disjoint paths, grant only reader tools with `mcp: false`, or use `concurrency: 1`.
An agent can declare the area it alone writes (`writeSet: [.research/]` in `research`); a write-capable leg that gives
no `writeSet` of its own inherits it, so a write-capable but read-in-intent agent is not refused as an
unknown writer, and a leg that does name one keeps its own. Read-only legs do not inherit defaults.

```markdown
---
name: my-project-lead
persona: true
delegation:
  requireBrief: true
  outputContract: finding
  requireDisjointWrites: true
  requireFreshVerification: true
  verificationAgents: [my-checker]
council: { strategy: critic-loop, roster: my-repair-team, params: { rounds: 3 } }
---
Delegate bounded work, then accept completion only after fresh evidence.
```

The six required `brief` fields are `objective`, `scopeRoe`, `position`, `constraints`,
`requiredArtifacts`, and `stopConditions`. `verificationAgents` names ordinary installed agents;
there is no built-in verifier identity.

Set `delegation.preferDirect: true` to make direct work the default for this persona. It can still
delegate or convene a council when the task merits one. Describe the persona's skill interests in
its body using topics, artifacts or evidence standards that can match the user's installed catalog.
On a user request the supervisor gets a shared instruction to reuse relevant loaded skills or look
for a fit before substantive work. This uses the discovery tools available in that session. A custom
persona with mandatory pre-turn orchestration starts its declared run before the supervisor sees
the request. Set worker skills explicitly when that workflow requires a specific installed skill.

Two cases differ. A missing or model-disabled name in `delegate.skills` fails before provider
use. If optional guidance is mentioned only in the task text, the worker can inspect what fits;
it should not silently substitute a similarly named procedure. Compare the intended deliverable,
project version and exclusions, and report a missing requirement. A selected skill's instructions
are already in the worker's prompt. Skill Optimizer, when installed, owns catalog search;
Persona does not rewrite the ranking, require its installation or grant tools through a skill.

When `requireBrief` is enabled, it also applies to read-only scouts. Single-worker calls put the
brief alongside `agent` and `task`; parallel calls put a complete brief inside **each** `tasks[]`
entry. A top-level brief is not inherited by the batch, and prose in `task` does not replace these
fields. A missing-brief error means the batch was rejected before any worker started: correct all
affected entries before retrying.

**A mandatory-orchestration persona** — `orchestration:` runs automatically every turn, while
`council:` runs only when requested. Only `ok: true` is presented as a ruling; failures, cancellation,
and unresolved output remain labelled evidence to repair and verify.

```markdown
<!-- .pi/agents/myguard.md -->
---
name: myguard
persona: true
orchestration: { mode: strategy, strategy: magi, roster: magi, params: { reflect: false } }
---
Every turn is decided by the MAGI triarchy first (no reflection round); present and act on it.
```

**Coaching** — add `coaching: true` to give children `contact_supervisor`, then read and answer
progress or decisions: progress arrives with the next delegate result, completion or `peek`, a
blocking decision wakes the supervisor, and `intercom reply` answers it.

**A custom agent** — the body is the worker prompt and the frontmatter sets its capabilities:

```markdown
<!-- .pi/agents/hardener.md -->
---
name: hardener
description: Locks down a change's security posture — authz, input validation, secrets handling.
tools: [read, grep, edit, bash]
model: opus
isolation: worktree
---
You are the Hardener. Given a diff or area, find and FIX authz/access-control gaps, injection and
unsafe-sink risks, secrets/token mishandling, and missing input validation. Cite `file:line`.
```

#### Fixed context cost

An **installed agent** here means a worker definition Pi Persona has loaded, such as
`scout` or `reviewer`. It is not a running worker, an installed model or an active persona.
Check the `agents` row in `/doctor`. The catalog reads `<agentDir>/persona/agents/`
(normally `~/.pi/agent/persona/agents/`), trusted project definitions in `.pi/agents/`
and any extra discovery directories. Markdown files with `persona: true` define
supervisor personas, not workers.

The supervisor sees a short roster, not every worker's system prompt. The selected
worker gets its own instructions. For an occasional specialty, add a `role` to an
appropriate agent rather than installing another definition. A role is extra guidance:
it cannot turn `operator` into Dev's configured `verifier`, grant tools or transfer a
saved conversation. Keep named definitions for recurring contracts and team members.

Persona leaves `delegate` and `council` out of the model's declarations if the worker
catalog is empty **or** the current persona has no eligible targets. The next request
after a switch, seed or reload reflects the new set. Intercom still reads reports and
Flow can call permitted tools. Neither an empty job list nor a short question disables
anything. A session with a fully authorized team normally keeps the same declarations
on each request. Job logs and cancellation remain useful even without permission to
start a command.

For an intentionally small reading profile, use a persona with
`tools: { allow: [read, grep, find, ls], deny: [delegate, intercom] }`.
That changes permissions. Merely preferring direct work does not. Pi's optional
CodeMode-only presentation moves many descriptions into the system prompt and
does not guarantee fewer tokens. See the [comparison](https://github.com/AeonDave/pi-persona/blob/main/docs/EVALS.md#which-tools-reach-the-provider).

First-request characters measured offline on Pi 1.10.0, Windows, on 2026-12-15. These are
SDK prompt text and serialized tool declarations, not tokens or charges. The Dev rows use
stock agents. The catalog, skills, platform and provider's cache behavior matter.

| Configuration | System prompt | Tool definitions | Tools |
|---|---:|---:|---:|
| Pi without the extension | 2,398 | 2,969 | 4 |
| Persona, no workers and no active persona | 4,795 | 17,434 | 17 |
| `dev` (default) | 12,861 | 29,539 | 19 |
| `delegation.preferDirect: true` | 12,009 | 29,539 | 19 |
| `tools: { deny: [delegate] }` | 6,384 | 21,320 | 18 |
| `tools: { deny: [delegate, council, flow, intercom] }` | 6,384 | 14,100 | 15 |
| ...plus `timer, monitor, script` | 5,846 | 8,587 | 12 |

- A denied tool is neither offered nor callable, so a deny list removes its schema and, for `delegate`, the delegation brief.
- Denying `intercom` also disables Exocom participation and worker messaging.
- `PI_PERSONA_NUDGE=off` removes runtime reminders but no fixed text.
- Exocom, when enabled, adds about 10,900 characters of tool definitions.

A deny list removes capabilities. It is not a way to measure savings at equal capability.
The runtime's ownership, verification and failure-reporting rules still apply.

### Flows

A flow is a short JavaScript script that the model writes and `flow` runs in the background. Use
one when later steps branch or loop on earlier results in a shape no council strategy already
names: find problems, fix them, and repeat until none are left. For one worker or one plain batch,
`delegate` is simpler and remains the right tool; items found and then each verified is `map`, and
one draft revised under critique is `critic-loop`. The supervisor starts a flow on its own
judgement, or when you ask for one.

```js
for (let round = 1; round <= args.rounds; round++) {
  const found = await tools.delegate({ agent: "scout", brief: args.brief,
    task: `List the defects left in ${args.target} as a JSON array of {file, issue}; [] when clean.` });
  if (!found.ok || !Array.isArray(found.data)) return { failed: found.output };
  if (found.data.length === 0) return { clean: true, round };
  log(`round ${round}: ${found.data.length} to fix`);
  // Multiple findings can concern the same file. Do not start overlapping writers.
  const fixed = await tools.delegate({ concurrency: 1, tasks: found.data.map((d) => (
    { agent: "operator", brief: args.brief, task: `Fix ${d.file}: ${d.issue}` })) });
  if (!fixed.ok) return { failed: fixed.output };
}
return { clean: false };
```

A refused call is a value, not an exception: check `ok`, or a delegation the active persona
refused (a missing `brief`, for example) reads as an empty result.

| In a script | Meaning |
|---|---|
| `await tools.<name>(args)` | Calls a tool the persona can call, with the same arguments, hooks and permission checks as a call from the model. Resolves to `{ ok, output, data }`; a failed or blocked call is `ok: false`, never an exception. `data` is the parsed value when `output` is JSON. |
| `tools.delegate`, `tools.council` | Wait for their workers. `output` is the worker's own answer, with `runId`, and `error` and `failureKind` on failure. `results` has one entry per `delegate` task at any count, and one for a whole `council`. Every delegation rule applies, including required briefs and write ownership. |
| `log(text)` | Shows a progress line on the flow's row. |
| `args` | The JSON object passed as `args` in the `flow` call, `undefined` when omitted or `null`. Any other value is refused before the script starts. |
| `return value` | The flow's report. The supervisor receives it quoted as untrusted worker output; the full body stays in the result archive. |

Use `Promise.all` for parallel calls. The script runs in a sandbox with no files, network, timers
or imports, so everything it does goes through a tool.

Use the exact registered name for a tool, including in `tools[args.name](input)`. If Pi reports
that its namespace is still connecting, that call waits up to one minute. Other calls can proceed.
Pi reports pending MCP namespaces for servers with codemode or deferred tools. A direct-only
server that exceeds Pi's initial startup wait becomes callable once its tools register.
A failed connection or timeout gives the script `{ ok: false, output }`. Stopping the flow cancels
its wait and leaves the shared connection available to other callers.

| Limit | Value |
|---|---|
| Tool calls per flow | 256; the next call ends the flow as failed |
| Runs a script starts | 64 (one per `delegate` task or `council`). A batch that cannot fit returns `ok: false`, starts no workers and leaves the remaining budget intact. |
| Tokens of the runs it waited for | 1,000,000 input and output; once spent, the next launch is `ok: false` |
| Computation between two awaits | 2 seconds |
| Memory | 64 MiB |
| Script size | 64 KiB |
| Returned value | 1 MiB as JSON |

A script that waits for something no tool call will settle is ended as failed.

An interactive session gets a run id at once and one follow-up when the script ends. Headless
`pi -p` blocks and returns the value inline. Stopping the flow (`x` on its row, or `intercom stop`)
interrupts the script and stops the workers it started; workers that already finished keep their
archived reports. A reload ends the flow.

Workers started by a script appear under the flow's row and can be read, steered and stopped like
any other. They are not saved for continuation; start a worker with `delegate` when you plan to
resume it. A script can call `bash` or `edit` if the persona can, and it does so in the background
while you keep working.

A flow has no approval step. When a decision is yours, the script returns, the supervisor asks
you, and a second flow continues. A flow cannot start another flow, cannot be resumed after a
failure, and is not saved under a name.

**A structured-return contract** — save as `.pi/contracts/ship-verdict.contract.json` so votes and
judges can tally fields mechanically:

```json
{ "name": "ship-verdict",
  "fields": {
    "vote":       { "type": "string", "required": true },
    "severity":   { "type": "enum",   "values": ["low", "medium", "high", "critical"] },
    "confidence": { "type": "number", "min": 0, "max": 1 }
  }
}
```

**A preset keeps persona files to one line** — save as `.pi/presets/magi-rounds.preset.json`:

```json
{ "strategy": "council-rounds", "roster": "magi", "params": { "rounds": 3, "bestOf": 3 } }
```

```yaml
# any persona's frontmatter
council: { preset: magi-rounds }
```

For one-line strategy calls and the canonical parameter defaults, use the table in
[`STRATEGIES.md`](./STRATEGIES.md). A new vote rule or custom loop adds
`src/orchestration/strategies/<name>.ts`, registers it in `strategy.ts`, and gets a stub-engine unit
test; the data-driven definitions above require no core change.

## Commands, flags, and environment

**Keys** — `f8` cycles persona; `f9` or `/agents` opens the activity overlay: ↑↓ navigate, ⏎ open, `x`
stop, `s` steer, and Esc close. `X` (list view) stops every running leaf agent that `x` could stop (armed
timers, monitors, scripts and Exocom peers are skipped): the first press states the count (`press X again to
stop N running agents`), any other key or a changed set re-asks. It is offered only for two or more;
queued or later stages may still start.
PageUp/PageDown move by the visible list, group or output page. Navigation follows Pi's configured
keybindings. Steering uses native single-line input with paste, Unicode and cursor editing; Escape
cancels composition and F9 closes the panel from every view.
Timers, Monitors, Scripts and Exocom have separate presentation groups. Space/Left/Right folds a
selected resource group or delegate batch; group headings also accept
clicks in Pi alternate-screen mode. The widget and F9 share fold state, and folded agent groups
retain attention counts for failed, waiting and stalled descendants. Exocom details
are read-only. `script` supports `run` (executable + literal `args`, or inline shell `code`), `list`,
`stop` and `result`; see [background programs](MONITORS.md#background-programs).

In the conversation, expand a `timer arm`, `monitor arm` or `script run` call to read the reminder,
executable and literal arguments, or inline script. Failed workers show their cause in the widget
and F9. Expand the failure card for the original diagnostic.

**Commands** — `/persona [name|off|list|reload|seed|restore|models [council-persona]]` ·
`/persona-settings [show]` · `/models [query]` · `/orchestrate <task>` ·
`/peek [id]` · [`/target`](#target-mode) · [`/handoff [goal]`](#handoff-to-a-fresh-session) · `/exocom` · [`/doctor [fix]`](#native-ossearch-tools).

`/persona off` deactivates the current persona. After an update, use `/persona seed` to install
missing defaults. If a copy fails, check `/doctor` for the affected paths and retry after fixing
them. Opt-in first-run seeding retries an incomplete installation on the next startup.

`/persona restore` overwrites the bundled personas, agents, contracts, presets and `teams.yaml`
in the user persona directory. It preserves additional files. For example, custom
`agents/pippo.md` (a persona) and `agents/pluto.md` (an agent) survive
unchanged. Reusing a bundled destination filename means opting into its replacement. This is not a
reset of `settings.json`, credentials, sessions or project-local overrides. Definitions are reloaded
afterward, including any preserved custom persona that was active.

`/doctor` reports the cross-process broker's lifecycle on one line: `broker: on — endpoint …` once
the host is listening, `broker: on — (starting…)` mid-attempt, or
`broker: on — (not started — no child-engine build yet)` before any child-engine build has run. A
bind failure reports on its own, without the `on —` prefix or a connected-children count (there is
neither while down): `broker: failed — <reason>` — children built while it is down spawn without a
bus endpoint, so they never burn connect backoff against a dead socket, and the next child-engine
build retries. A connected broker child's status shows `⇄ <handle>`; if that connection drops, the
status flips to `⇄ offline` and a fresh ask on it fails fast instead of hanging.

`/doctor` also reports the installed host's version against this extension's floor: `pi: <version>
(requires ≥ 1.12.0)`, with a trailing `— BELOW FLOOR` marker once an installed version fails the
check (`src/core/pi-compat.ts`). `pi: unknown` means the host's own `package.json` could not be
resolved (a non-standard install layout) — not a failed check.

The next line probes `git --version` exactly as worktree isolation, `compete` and change reports
run git: `git: git version …`, or `git: UNUSABLE (<git's first error line>)` when git fails for the
Pi process. On an Apple Silicon Mac, `xcrun: error: unable to load libxcrun … need 'x86_64'` means
Node (and therefore Pi) runs as x86_64 under Rosetta while the Command Line Tools are arm64-only:
install a native arm64 Node and reinstall Pi. After a `/doctor` run, `/persona-settings` diagnostics
repeat that probe; they never start git themselves.

**CLI flags** — `--persona <name>` starts with that installed persona and errors if it is missing;
`--exocom` joins this workspace's Exocom plane; `--exocom=Ab0T` joins another workspace's scope
from a different cwd. Pi owns `--model <provider/id>`, `--thinking
<off|minimal|low|medium|high|xhigh|max>`, and `--list-models`.

Use `pi --agent-dir <directory>` to keep Persona settings, worker resources and Exocom in the
selected Pi profile. Pi also accepts `PI_CODING_AGENT_DIR`. When neither is set, an existing
`PI_AGENT_DIR` override still selects the Persona directory. A terminal that restores a Pi
session automatically can restore its Pi profile. Reapply any launch-only `--persona` or
`--exocom[=code]` selection when restarting that session.

| Variable | Default | Effect |
|---|---|---|
| `PI_PERSONA_ENGINE` | in-process | `child` spawns each sub-agent as an isolated `pi` process |
| `PI_PERSONA_CHILD_THINKING` | inherited | reasoning effort for child-engine sub-agents |
| `PI_PERSONA_SEED` | off | `on` auto-installs bundled personas on first run |
| `PI_PERSONA_BROKER` | on | `off` disables the cross-process comm plane for child, worktree, and MCP legs |
| `PI_PERSONA_PEEK_MS` | 30000 | fast async stall-card/message tick; `0` disables it. This and the three millisecond settings below accept integers from 0 to 2147483647, like `/persona-settings`; any other value falls back to the default |
| `PI_PERSONA_CHECKIN_MS` | 0 | opt-in periodic operator status entries while async children run; positive milliseconds enable them. Live progress and stall/recovery entries remain independent; no model wake |
| `PI_PERSONA_AGENT_MAX_MS` | off | opt-in per-agent hard wall-clock cap; unset leaves healthy work running |
| `PI_PERSONA_AGENT_STARTUP_MS` | 300000 | startup deadline for a child that makes no progress; `0` disables it. Like the idle window, a leg waiting on a supervisor reply is not idle: the watchdog re-arms while its ask is pending, instead of killing on a blind ceiling |
| `PI_PERSONA_NUDGE` | on | `off` silences delegation and persistence nudges and disables the repeated peek/result and long-sleep guards; inline-result checkpoints stay in model-visible tool results and are mirrored to durable, expandable TUI-only cards |
| `PI_PERSONA_EXOCOM` | off | `1` joins the current workspace Exocom scope; cross-workspace selection is CLI-only |
| `PI_PERSONA_DISABLE` | unset | any non-empty value disables the whole extension for this process (also set internally as the fork-bomb guard on delegated legs) |
| `PI_PERSONA_DIRS` | none | extra discovery directories (`;`/`,`-separated), searched alongside the user and project agent folders |
| `PI_PERSONA_DEFAULT` | none | activation-time initial persona, below `--persona` and above native settings, the Persona profile default, and the remembered selection |
| `PI_PERSONA_KEY` | `f8` | keybinding that cycles installed personas |
| `PI_PERSONA_PERSIST` | on | `off` stops remembering the last-selected persona across sessions |
| `PI_PERSONA_DELEGATE_DEFAULT` | allow | `deny` (or an off-word) makes an unlisted delegate target default-deny instead of default-allow |
| `PI_PERSONA_ASYNC_RETAIN` | 64 | how many settled-but-uncollected async runs are retained before FIFO-evicting the oldest (equals the `tasks` cap, so one call can never evict itself) |
| `PI_PERSONA_LEDGER_V2` | off | `on` widens the delegation-ledger retry-veto key to also include role/tools/isolation, not just agent+model+task |
| `PI_PERSONA_DEBUG` | off | any value writes `[pi-persona]` diagnostics (engine choice, swallowed notifier and bridge errors) to stderr |
| `PI_PERSONA_LEG_CHANGE_REPORT` | on | `off` disables the non-worktree files-changed report (two `git status` spawns per leg) |

`PI_PERSONA_STATE_FILE` is only a migration input for the retired standalone state file; it no
longer selects an active persistence path. The canonical store is always
`<agentDir>/persona/settings.json`.

## Development

Use Node 26 (`.node-version`, also used by Windows and Ubuntu CI) and Pi 1.12.0.
The Node minimum applies from 3.0.0; earlier releases accept Node.js 22.19.
Native search integration tests require `rg` and `fd` on PATH. See the
[contributor commands](../AGENTS.md#commands) for provisioning and isolated checks.

```sh
npm ci
npm audit --audit-level=low
npm run typecheck
npm test
```

The architecture contract is [`ARCHITECTURE.md`](./ARCHITECTURE.md), orchestration behavior is
[`STRATEGIES.md`](./STRATEGIES.md), and the
observer/export contract is [`TELEMETRY.md`](./TELEMETRY.md). After updating Pi packages, run
`npm run typecheck`: it catches changes at the in-process session and `ThinkingLevel` seams.
