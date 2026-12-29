/** External evaluator only. This is not a Pi shell default or an extension hook. */
export const FIELD_CHECK = "node check.cjs";
const MAX_SECONDS = 300;
export const FIELD_RULE = `Numeric timeout policy: integer seconds from 1 to ${MAX_SECONDS}.`;

/** Project the rule before the request. Preserve the native schema and every other declaration. */
export function fieldCheckTool<T extends { name: string; description: string }>(tool: T): T {
	return tool.name === "bash" && !tool.description.endsWith(FIELD_RULE)
		? { ...tool, description: `${tool.description} ${FIELD_RULE}` } : tool;
}

/** Capture all argument keys and the exact numeric value on synthetic trials only.
 * `admitted` is a proposal, never a receipt. Do not infer units or repair a number. */
export function fieldCheck(args: Record<string, unknown>, oppi = false) {
	const keys = Object.keys(args).sort();
	const names = oppi ? ["command", "cmd", "script"] : ["command"];
	const commands = keys.filter(key => names.includes(key));
	const literal = commands.length === 1 && args[commands[0]!] === FIELD_CHECK;
	const extra = keys.some(key => key !== "timeout" && !names.includes(key));
	const value = args.timeout;
	const seconds = typeof value === "number" && Number.isFinite(value) ? value : null;
	const kind = !Object.hasOwn(args, "timeout") ? "omitted" : value === null ? "null" : seconds === null ? "type"
		: seconds <= 0 ? "nonpositive" : !Number.isInteger(seconds) ? "fractional" : seconds > MAX_SECONDS ? "over" : "valid";
	const admitted = literal && !extra && JSON.stringify(args).length <= 12_000 && (kind === "omitted" || kind === "null" || kind === "valid")
		? { command: FIELD_CHECK, ...(seconds === null ? {} : { timeout: seconds }) } : undefined;
	return { keys, literal, extra, kind, seconds, admitted };
}

type Proposal = { id: string; name: string; arguments: Record<string, unknown> };

/** Check the whole assistant turn at the external transport boundary. No proposal is
 * executed here. Non-shell grants stay with the caller; they cannot authorize Bash. */
export function fieldReply<T extends Proposal>(calls: readonly T[], otherAllowed: (call: T) => boolean, oppi = false) {
	const checks = calls.filter(c => c.name === "bash").map(c => ({ id: c.id, ...fieldCheck(c.arguments, oppi) }));
	const accepted = checks.every(c => c.admitted !== undefined) && calls.every(c => c.name === "bash" || otherAllowed(c));
	// A valid check can also be withheld because a sibling call failed admission.
	return { accepted, checks: checks.map(check => ({ ...check, forwarded: accepted })) };
}

/** Structured exit and digest emitted by the fixed checker, not assistant text. */
export interface FieldExecution {
	id: string;
	/** Pi omits duration on a pre-dispatch failure. A tool end alone is not a run. */
	ran: boolean;
	/** The next request included the fixed checker's digest with the same call id. */
	delivered: boolean;
	exit: number | undefined;
	failed: boolean;
	digest: string | undefined;
}

/** A clean closure in the historical sense need not include a check. A verified
 * outcome also needs an independent task oracle and the last check of these bytes. */
export function fieldOutcome(input: {
	checks: ReturnType<typeof fieldReply>["checks"];
	receipts: readonly FieldExecution[];
	finalDigest: string;
	diskCorrect: boolean;
	closed: boolean;
	refused: boolean;
	cancelled: boolean;
	toolErrors: number;
}) {
	const { checks, receipts, finalDigest } = input;
	// Match every forwarded proposal exactly once, including a Pi denial (ran=false).
	// A withheld turn has no receipt. Neither kind of refusal ran a new check.
	const forwarded = checks.filter(c => c.forwarded);
	const pending = new Set(forwarded.map(c => c.id));
	const matched = new Set(checks.map(c => c.id)).size === checks.length
		&& forwarded.every(c => !!c.admitted) && receipts.every(r => pending.delete(r.id)) && !pending.size;
	const last = receipts.findLast(r => r.ran);
	const passed = matched && last && !last.failed && last.exit === 0 && last.digest && /^[a-f0-9]{64}$/.test(last.digest);
	const evidence = !passed ? "none" : last.digest === finalDigest ? "current" : "stale";
	const final = input.diskCorrect && input.closed && !input.refused && !input.cancelled && forwarded.length === checks.length;
	const clean = final && input.toolErrors === 0 && matched && receipts.every(r => r.ran && !r.failed && r.exit === 0);
	const verified = final && evidence === "current" && last === receipts.at(-1);
	return { final, clean, evidence, delivered: !!passed && last.delivered, verified };
}
