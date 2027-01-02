/**
 * DelegationNudge — a pure state machine that watches the supervisor's OWN tool-result stream
 * and, when hands-on work burns too much context without a hand-off, returns a short reminder to
 * append to the offending tool's result. This is the runtime reinforcement the static persona
 * prompt cannot give: the persona directive sits at the TOP of the context and its behavioral pull
 * decays as recent tool output balloons ("delegate the breadth" loses the tug-of-war against 50
 * commands of momentum). The nudge lands in RECENT context — on the very command that triggered
 * it — where a decaying system-prompt line has no force.
 *
 * The trigger is REPETITION, not raw volume. The antipattern the persona warns against is "chaining
 * sweeps by hand" — a RUN of substantive hands-on commands with no hand-off (a dirbust/spray/enum
 * loop). Output volume alone is a poor proxy: a single big file read is high-volume but a legitimate
 * one-shot that belongs to reading-budget-discipline (grep-first), not delegation. So the primary
 * trigger counts consecutive SUBSTANTIVE hands-on tool calls since the last hand-off — a tiny call
 * (echo/cd/one-line check) is orchestration glue and does not advance the run; a run reaching the
 * threshold is a by-hand sweep. Tool identity is not required (a real sweep mixes read/grep/curl). A
 * high single-command threshold stays as a SECONDARY trigger for a genuinely enormous one-shot dump
 * (a sign it should have been detached/quarantined). A hand-off (delegate/council/flow) resets the run;
 * nothing else does.
 *
 * Backoff: repeating the identical reminder is noise once the operator has seen it and kept going —
 * often because the work is session-bound and cannot be delegated at all (a live shell / tunnel a
 * sub-agent can't inherit; from the supervisor side that loop is indistinguishable from a delegable
 * sweep, so no signal can separate them). Each un-actioned nudge WIDENS the next run window (n× the
 * base): the reminder lands early, then de-escalates. Pure — no I/O, fully unit-testable.
 *
 * The module also hosts the two call-time wake guards, {@link PollGuard} and {@link longWaitSeconds}.
 */
import { recommendModels, shortlistModels } from "./model-catalog.ts";
import { modelCostTiers, type ModelCostMetadata } from "./model-tier.ts";

/** Tools that mean "the operator handed work off" — they end (reset) a by-hand run. */
export const HANDOFF_TOOL_NAMES: ReadonlySet<string> = new Set(["delegate", "council", "flow"]);
/** Supervision and catalog discovery prepare work; they neither advance nor reset a
 *  hands-on sweep. Use registered names only, never infer setup from a path or script. */
const GLUE_TOOLS = new Set([
	"intercom", "timer", "monitor", "script",
	"models", "skill_search", "tool_search", "optimizer_tool_search",
]);

/** An exemption needs both Pi's explicit parent IDs and the complete native codemode
 * calls snapshot. No script parsing or inferred parentage. Unknown, mixed, model,
 * deeper, failed or missing calls leave ordinary accounting intact. No payloads kept. */
export class CodemodeSetup {
	private static readonly MAX_RECORDS = 512;
	private readonly children = new Map<string, Map<string, string>>();
	private count = 0;

	clear(): void { this.children.clear(); this.count = 0; }

	record(parent: string, id: string, name: string, failed: boolean): void {
		if (++this.count > CodemodeSetup.MAX_RECORDS) return;
		const calls = this.children.get(parent) ?? new Map<string, string>();
		calls.set(id, !failed && GLUE_TOOLS.has(name) && !calls.has(id) ? name : "");
		this.children.set(parent, calls);
	}

	matches(parent: string, details: unknown): boolean {
		const children = this.children.get(parent);
		if (this.count > CodemodeSetup.MAX_RECORDS || !children || !details || typeof details !== "object" || !("calls" in details)) return false;
		const calls = details.calls;
		if (!Array.isArray(calls) || calls.length !== children.size) return false;
		const remaining = new Set(children.keys());
		for (const call of calls) {
			if (!call || call.status !== "ok" || !call.name || call.name !== children.get(call.id)
				|| !remaining.delete(call.id) || this.children.has(call.id)) return false;
		}
		return remaining.size === 0;
	}
}

/** Mutation tools often return only a terse acknowledgement. Their output size is not a useful
 * proxy for the amount of direct coding work, so every call counts as substantive. */
const MUTATING_TOOLS = new Set(["edit", "write", "apply_patch"]);

/** Stable, fixed-size identity for an untrusted failed tool result. The input is streamed through
 * the hash and never retained in the nudge state; the stored key is only the length + 32-bit digest. */
function fingerprintFailure(text: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return `${text.length}:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export interface NudgeThresholds {
	/** A single result at/above this many chars is a fat one-shot dump — nudge on its own. Kept
	 *  high so a normal large file read doesn't trip it; only a linpeas/ffuf-scale dump does. */
	singleHeavyChars: number;
	/** A run of this many consecutive SUBSTANTIVE hands-on commands (no hand-off) is a by-hand
	 *  sweep — the primary trigger. Counts steps, not bytes, so one big read never trips it. */
	runLength: number;
	/** A command whose output is below this many chars is orchestration glue (echo/cd/one-line
	 *  check), not a sweep step: it does not advance the run counter. */
	minStepChars: number;
	/** Minimum cumulative burn (chars since last hand-off) before a sweep run can fire. Without
	 *  this, a few tiny git/grep commands (200 chars each = 600 total ≈ 0k tokens) trip the nudge
	 *  and renderNudge prints "~0k tokens" — advice to "delegate what burns context" when nothing
	 *  burned. This floor gates the sweep so it only fires when the burn is substantive.
	 *  Defaults to `DEFAULT_NUDGE_THRESHOLDS.minSweepBurnChars` when omitted. */
	minSweepBurnChars?: number;
	/** Number of identical consecutive failed hand-off reminders to suppress before repeating one. */
	failedHandoffBackoff?: number;
}

export const DEFAULT_NUDGE_THRESHOLDS: NudgeThresholds = {
	singleHeavyChars: 40_000, // ~10k tokens in one command — a fat one-shot dump
	runLength: 3, // 3 substantive hands-on commands in a row without a hand-off = a by-hand sweep.
	// The standing delegation brief (core/brief.ts) carries the default every turn; this is the
	// reactive backstop for the supervisor who grinds a sweep through it anyway. It lands EARLY on
	// purpose: by the fifth by-hand step the context is already spent, which is the cost it prevents.
	minStepChars: 200, // below this a command is glue, not a sweep step
	minSweepBurnChars: 4_000, // ~1k tokens cumulative — below this the sweep is cheap triage, not a grind
	failedHandoffBackoff: 1, // suppress one identical immediate repair reminder; the failure remains visible
};

/** chars → ~thousands of tokens (≈4 chars/token), for the human-facing nudge text. */
const toK = (chars: number): number => Math.round(chars / 4 / 1000);

/**
 * Keep runtime reinforcement structured for both its semantic tool-result copy and the dedicated
 * TUI card. It is never moved to a hidden-only context channel; expanding either surface reveals
 * the same labelled checkpoint.
 */
function renderVisibleCheckpoint(title: string, lines: readonly string[]): string {
	return [`⟢ pi-persona · ${title}`, ...lines.map((line) => `  ${line}`)].join("\n");
}

/**
 * Honest lead: name what actually tripped the nudge. A single fat dump blames THAT command; a
 * cumulative streak names the accumulated burn (never the tiny command that merely crossed the
 * line — printing its ~0k size looked like the nudge fired on nothing). The tail acknowledges that
 * not all burn is delegable: work bound to one interactive session a sub-agent can't inherit
 * (a live shell, a specific tunnel) stays with you — then the fix is to keep it lean, not to hand off.
 */
function renderNudge(reason: "dump" | "sweep", run: number, burn: number, size: number, hints: NudgeHints, repeat: boolean): string {
	const signal =
		reason === "dump"
			? [`Trigger: one direct tool result · ~${toK(size)}k estimated output tokens.`, `Scope: ~${toK(burn)}k in the current direct-work streak.`]
			: [`Trigger: ${run} substantive direct tool calls · ~${toK(burn)}k estimated output tokens.`, "Scope: since the last successful hand-off."];
	let action = "Action: delegate independent work; repair weak hand-offs, then re-dispatch.";
	if (repeat) action = REPEATED_ACTION;
	else if (hints.roster) action = `Action: hand remaining independent breadth to a leg — ${hints.roster} — choose a known compatible model from your provider or inherit yours, then supervise.`;
	return renderVisibleCheckpoint("delegation checkpoint", [
		...signal,
		action,
		...(!repeat && hints.models ? [`Model candidates (your provider; account support may vary): ${hints.models}`] : []),
		"Keep local: quick checks or coupled/session-bound work; keep it lean and grep-first.",
	]);
}

/** Stable copy shared with the checkout-only historical size projection. */
export const REPEATED_ACTION = "Action: delegate independent work using the current roster and provider, then supervise.";

/** Longest roster / model list carried on a checkpoint line — one bounded line, never a paragraph. */
const HINT_CLIP = 320;

/** Run a caller-supplied thunk into one bounded, single-line string, or undefined. The text comes from
 *  installed agent descriptions and the model registry, so it is collapsed (no newline can forge a
 *  card line) and clipped; a throwing or empty thunk is simply no hint — it must never break the hook. */
function hint(thunk: (() => string | undefined) | undefined): string | undefined {
	if (!thunk) return undefined;
	let raw: string | undefined;
	try {
		raw = thunk();
	} catch {
		return undefined;
	}
	const text = raw?.replace(/\s+/g, " ").trim();
	if (!text) return undefined;
	return text.length > HINT_CLIP ? `${text.slice(0, HINT_CLIP - 1)}…` : text;
}

/** Live context the reminder cites. Thunks, not values: both change under a running session (agents on
 *  `/persona reload`, the session model on a switch), so they are read when the reminder fires. */
export interface NudgeOptions {
	/** Who to hand the breadth to, e.g. `scout (reads) · operator (edits, runs)`. */
	roster?: () => string | undefined;
	/** Catalog candidates for this provider, not account entitlement (the session's own marked). */
	models?: () => string | undefined;
}

interface NudgeHints {
	roster?: string | undefined;
	models?: string | undefined;
}

/** Longest description carried per agent on the roster line. */
const ROSTER_DESC_CLIP = 40;

/** Rank eligible targets by first mention, then by configured preferences, then registry order.
 *  No preference can add an agent to the input list. A mention is a whole-word,
 *  case-insensitive match of the agent's name, so `scouting` is not `scout` and `evidence-verifier` is
 *  not `verifier`. Pure. Returns a new array. */
export function orderByMention<T extends { name: string }>(
	agents: readonly T[],
	personaPrompt: string | undefined,
	preferred: readonly string[] = [],
): T[] {
	const prompt = personaPrompt ?? "";
	if (!prompt && !preferred.length) return [...agents];
	const rank = (name: string): number => {
		if (!name) return Number.POSITIVE_INFINITY;
		const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const at = prompt.search(new RegExp(`(?<![\\w-])${literal}(?![\\w-])`, "i"));
		if (at >= 0) return at;
		const fallback = preferred.indexOf(name);
		return fallback < 0 ? Number.POSITIVE_INFINITY : prompt.length + fallback;
	};
	return agents
		.map((agent, index) => ({ agent, index, at: rank(agent.name) }))
		.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.index - b.index))
		.map((entry) => entry.agent);
}

/** The reminder's roster: `name (clipped description)` for the first `max` delegate targets, joined
 *  ` · `. The caller passes the capability-filtered targets, so it never names an agent the persona
 *  cannot call. Undefined when there are none. */
export function renderNudgeRoster(agents: ReadonlyArray<{ name: string; description?: string }>, max = 4): string | undefined {
	const parts = agents.slice(0, max).map((agent) => {
		const description = (agent.description ?? "").replace(/\s+/g, " ").trim();
		if (!description) return agent.name;
		const clipped = description.length > ROSTER_DESC_CLIP ? `${description.slice(0, ROSTER_DESC_CLIP - 1)}…` : description;
		return `${agent.name} (${clipped})`;
	});
	return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** Nearby naming/generation candidates: exact active model first, then provider-relative cost
 *  bands and version-ranked representatives. This does not prove account access or quality.
 *  Undefined when there is no session model or the provider has no catalog entries. */
export function renderNudgeModels(
	models: readonly ModelCostMetadata[],
	session: { provider: string; id: string } | undefined,
	max = 10,
): string | undefined {
	if (!session?.provider) return undefined;
	const own = models.filter((m) => m.provider === session.provider);
	if (own.length === 0) return undefined;
	const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 40;
	if (limit === 0) return undefined;
	const recommendations = recommendModels(own, session, Number.MAX_SAFE_INTEGER);
	const selected = recommendations.slice(0, limit);
	if (selected.length === 0) return undefined;
	const tiers = modelCostTiers(own, shortlistModels(own, undefined, Number.MAX_SAFE_INTEGER));
	const shown = selected.map((m) => {
		const ref = `${m.provider}/${m.id}`;
		return `${ref} [cost:${tiers.get(ref) ?? "unknown"}]${m.id === session.id ? " (you)" : ""}`;
	});
	return `${shown.join(", ")}${recommendations.length > shown.length ? " …" : ""}`;
}

export class DelegationNudge {
	private run = 0; // consecutive SUBSTANTIVE hands-on calls since the last hand-off
	private burn = 0; // cumulative output chars since the last hand-off (for the message only)
	private lastNudgeRun = 0; // run length at which we last nudged (the re-arm baseline)
	private nudges = 0; // cumulative nudges fired since the last hand-off (drives backoff)
	private failedHandoffKey: string | undefined;
	private failedHandoffRepeats = 0;
	private readonly t: NudgeThresholds;
	private readonly opts: NudgeOptions;
	private previousHints: NudgeHints | undefined;

	constructor(thresholds: NudgeThresholds = DEFAULT_NUDGE_THRESHOLDS, opts: NudgeOptions = {}) {
		this.t = thresholds;
		this.opts = opts;
	}

	/** The earlier checkpoint may no longer be in context. Keep the streak and backoff. */
	forgetHints(): void {
		this.previousHints = undefined;
	}

	/** Clear the run — call on a new session or persona switch. */
	reset(): void {
		this.forgetHints();
		this.run = 0;
		this.burn = 0;
		this.lastNudgeRun = 0;
		this.nudges = 0;
		this.failedHandoffKey = undefined;
		this.failedHandoffRepeats = 0;
	}

	/**
	 * Feed one supervisor tool result: its tool name, output length, and optionally its text identity.
	 * The text is fingerprinted immediately and never retained. Returns the reminder text to append to
	 * that result, or undefined to leave the result untouched.
	 */
	observe(toolName: string, size: number, handoffSucceeded = true, failureText?: string, skipRoutine = false): string | undefined {
		if (GLUE_TOOLS.has(toolName)) return undefined;
		if (HANDOFF_TOOL_NAMES.has(toolName)) {
			if (!handoffSucceeded) {
				if (toolName === "flow") return undefined; // self-describing failure (abort, a script error, a failed tool): never a re-dispatch cue
				const normalizedSize = Math.max(0, Math.floor(size));
				const identity = failureText === undefined ? `size:${normalizedSize}` : fingerprintFailure(failureText);
				const key = `${toolName}:${identity}`;
				if (key === this.failedHandoffKey) {
					this.failedHandoffRepeats += 1;
					const suppress = Math.max(0, Math.floor(this.t.failedHandoffBackoff ?? DEFAULT_NUDGE_THRESHOLDS.failedHandoffBackoff ?? 0));
					if (this.failedHandoffRepeats <= suppress) return undefined;
					this.failedHandoffRepeats = 0;
				} else {
					this.failedHandoffKey = key;
					this.failedHandoffRepeats = 0;
				}
				return renderVisibleCheckpoint("hand-off repair", [
					"Trigger: the hand-off reported a failure.",
					"Action: fix the cause (agent, model, brief or tool grant). Keep finished parts and re-dispatch everything unfinished: parts that failed or never started, or the whole call if it was refused before launch.",
				]);
			}
			// The operator delegated successfully — the by-hand run is over; the hand-off itself never nudges.
			this.reset();
			return undefined;
		}
		// A failed hand-off is only deduplicated when the next event is another failed hand-off;
		// direct work starts a fresh repair sequence.
		this.failedHandoffKey = undefined;
		this.failedHandoffRepeats = 0;
		if (skipRoutine) return undefined;
		const step = Math.max(0, size);
		this.burn += step;
		// Only a substantive step advances the run; a trivial call is orchestration glue, not a sweep
		// step (it neither advances nor resets the run — a stray echo mid-sweep doesn't break it).
		if (MUTATING_TOOLS.has(toolName) || step >= this.t.minStepChars) this.run += 1;
		// Backoff: each un-actioned nudge widens the next run window, so a long non-delegable
		// session-bound loop is reminded ONCE then left alone; a real runaway grind still trips the
		// widened window; a hand-off resets it. The dump trigger gets the same de-escalation —
		// repeated fat one-shots (a legit review loop) must not re-fire the identical reminder on
		// every result: after the first dump nudge, a full base window of further work must pass.
		const window = this.t.runLength * (this.nudges + 1);
		const dumpReady = this.nudges === 0 || this.run - this.lastNudgeRun >= this.t.runLength * this.nudges;
		const single = size >= this.t.singleHeavyChars && dumpReady;
		const burnFloor = this.t.minSweepBurnChars ?? DEFAULT_NUDGE_THRESHOLDS.minSweepBurnChars ?? 0;
		const sweep = this.run - this.lastNudgeRun >= window && this.burn >= burnFloor;
		if (!single && !sweep) return undefined;
		this.lastNudgeRun = this.run;
		this.nudges += 1;
		const hints = { roster: hint(this.opts.roster), models: hint(this.opts.models) };
		const repeat = Boolean(hints.roster || hints.models) && this.previousHints?.roster === hints.roster
			&& this.previousHints?.models === hints.models;
		this.previousHints = hints;
		return renderNudge(sweep ? "sweep" : "dump", this.run, this.burn, size, hints, repeat);
	}
}

/**
 * PersistenceNudge — the counterweight to premature surrender. Where {@link DelegationNudge} fires
 * when the supervisor grinds work BY HAND, this fires when a delegated leg comes back having GIVEN
 * UP: the child's report carries an explicit surrender/blocked marker. It returns a reminder to
 * append to that very result — in RECENT context, on the leg that just landed — that a delegating
 * supervisor must not bank a premature block: confirm it names a genuine missing capability, else
 * verify it directly or re-dispatch with a sharper brief. This is the runtime half of the operator
 * protocol's "reject premature surrender" rule; the top-of-prompt persona directive has decayed by
 * the time a blocked leg returns.
 *
 * Keyed on the ecosystem's OWN explicit protocol tokens (an operator emits `[BLOCKED: need X]`, a CTF
 * leg emits `FLAG: UNKNOWN`) — never a fuzzy "sounds stuck" guess, so it does not misfire on ordinary
 * prose. It inspects only `delegate`/`council`/`flow` results (a child's report); the supervisor's own tools
 * are DelegationNudge's job, so the two never fire on the same event. Pure — no I/O, unit-testable.
 */

/** Explicit surrender/blocked markers the operator + CTF protocols emit (operator.md). */
const SURRENDER_MARKERS: readonly RegExp[] = [/\[BLOCKED\b/i, /\bFLAG:\s*UNKNOWN\b/i];

const PERSISTENCE_NOTE = renderVisibleCheckpoint("delegated result needs verification", [
	"Trigger: a delegated leg returned BLOCKED/UNKNOWN.",
	"Verify: accept only concrete external blockers (access, credentials, or tools).",
	"Otherwise: verify directly or re-dispatch with a sharper brief.",
]);

export class PersistenceNudge {
	/**
	 * Feed one supervisor tool result: its tool name and the full text of the result. Returns the
	 * reminder to append when a delegated leg's report signals premature surrender, else undefined.
	 * The INLINE path: a `delegate`/`council`/`flow` tool_result the supervisor sees in the launching call,
	 * which only a headless session produces (an interactive one backgrounds all three).
	 */
	observe(toolName: string, text: string): string | undefined {
		if (!HANDOFF_TOOL_NAMES.has(toolName)) return undefined;
		return this.scan(text);
	}

	/**
	 * Tool-agnostic surrender check on already-known-to-be-a-leg-report text. The ASYNC path uses
	 * this: a background run (every interactive `delegate`, `council` and `flow`) delivers its report
	 * through the completion notifier as a fresh follow-up, or `intercom result` collects it explicitly
	 * — NOT a tool_result, so {@link observe}'s tool gate would never see it. The caller has already
	 * established the text is a settled leg's output.
	 */
	scan(text: string): string | undefined {
		return SURRENDER_MARKERS.some((re) => re.test(text)) ? PERSISTENCE_NOTE : undefined;
	}
}

/**
 * PollGuard — the call-time half of "end your turn, a finished run or batch wakes you". A peek (or a
 * `result` on a still-running run) whose signature equals the previous one for the same scope
 * learned nothing; asking again only holds the turn that the idle-gated completion wake needs to be
 * idle. Per scope, the first repeat is refused and the second asks Pi to end the turn (`terminate` is
 * a batch hint Pi honours only when every call in the batch sets it). No clock: a changed signature —
 * a run settled, started, queued, began waiting or newly crossed the stall threshold — is
 * new information and always allowed. Pure.
 */
export class PollGuard {
	private readonly seen = new Map<string, { sig: string; strikes: number }>();

	check(scope: string, sig: string): "ok" | "repeat" | "terminate" {
		const entry = this.seen.get(scope);
		if (entry?.sig !== sig) {
			this.seen.set(scope, { sig, strikes: 0 });
			return "ok";
		}
		entry.strikes += 1;
		return entry.strikes === 1 ? "repeat" : "terminate";
	}

	reset(): void {
		this.seen.clear();
	}
}

/** A foreground sleep at/above this duration holds the turn that background-child wakes need idle. */
const LONG_WAIT_SECONDS = 20;

const SLEEP_UNIT_SECONDS: Readonly<Record<string, number>> = { s: 1, m: 60, h: 3600, d: 86_400 };
const SLEEP_OPERAND = /^(\d+(?:\.\d*)?|\.\d+)([smhd]?)$/i;
const POWERSHELL_WAIT = /^start-sleep\s+(?:-(seconds|s|milliseconds|m)(?:\s+|:\s*))?(\d+(?:\.\d*)?|\.\d+)$/i;
// Inspect only simple foreground commands. Stop at shell syntax we cannot interpret reliably
// (quoted text, redirects, background jobs, substitutions or control blocks).
const PLAIN_COMMAND = /^[a-z0-9_./:@%+=,-]+(?:[ \t]+[a-z0-9_./:@%+=,-]+)*$/i;
const BLOCK_WORD = /^(?:if|then|else|elif|while|until|for|do|done|case|esac|function|exit|return)\b/i;

function literalWait(statement: string): number | undefined {
	const ps = POWERSHELL_WAIT.exec(statement);
	if (ps) return Number(ps[2]) / (ps[1]?.toLowerCase().startsWith("m") ? 1000 : 1);
	if (!/^sleep[ \t]/i.test(statement)) return undefined;
	let total = 0;
	for (const arg of statement.slice(5).trimStart().split(/[ \t]+/)) {
		const match = SLEEP_OPERAND.exec(arg);
		if (!match) return undefined;
		total += Number(match[1]) * (SLEEP_UNIT_SECONDS[match[2]!.toLowerCase()] ?? 1);
	}
	return Number.isFinite(total) ? total : undefined;
}

/** Duration of the first identifiable long foreground wait. */
export function longWaitSeconds(command: string): number | undefined {
	if (!/\bsleep\b/i.test(command)) return undefined;
	// Remove shell comments before splitting statements so a semicolon inside a comment stays inert.
	for (const group of command.replace(/(?:^|[ \t])#[^\r\n]*/gm, "").split(/;|\r?\n/)) {
		if (!group.trim()) continue;
		const commands = group.split(/&&|\|/).map(part => part.trim());
		// An ampersand backgrounds the entire AND-list or pipeline, including earlier commands.
		if (commands.some(part => !PLAIN_COMMAND.test(part) || BLOCK_WORD.test(part))) return undefined;
		for (const part of commands) {
			const seconds = literalWait(part);
			if (seconds !== undefined && Number.isFinite(seconds) && seconds >= LONG_WAIT_SECONDS) return seconds;
		}
	}
	return undefined;
}
