/** One explicitly requested objective. A round is a return from Pi's final boundary,
 * not a tool step, a worker wake, or a claim that the work is correct. */
export interface Target {
	objective: string;
	extra: number;
	check?: string;
}

export const TARGET_USAGE = `/target [--extra 0-5] [--check "command"] <objective> | status | pause | resume | clear`;

/** Read only leading options. Quoted checks are literal comparisons, not shell input. */
export function parseTarget(args: string): Target {
	let text = args.trim();
	let extra: number | undefined;
	let check: string | undefined;
	while (text.startsWith("--")) {
		if (/^--(?:\s|$)/.test(text)) {
			text = text.slice(2).trimStart();
			break;
		}
		const limit = /^--extra\s+([0-5])\s+/.exec(text);
		const command = /^--check\s+(?:"([^"\r\n]+)"|'([^'\r\n]+)')\s+/.exec(text);
		const literal = (command?.[1] ?? command?.[2])?.trim();
		if (limit && extra === undefined) {
			extra = Number(limit[1]);
			text = text.slice(limit[0].length);
		} else if (command && check === undefined && literal) {
			check = literal;
			text = text.slice(command[0].length);
		} else throw new Error(TARGET_USAGE);
	}
	if (!text || text.length > 4096 || (check?.length ?? 0) > 1024) throw new Error(`${TARGET_USAGE} (objective: 1–4096 characters; check: 1–1024)`);
	return { objective: text, extra: extra ?? 1, ...(check ? { check } : {}) };
}

export interface TargetEvidence {
	/** Only a solitary, successful model-only signal, never a line in the public answer. */
	request: boolean;
	answer: boolean;
	fresh: boolean;
	exit?: number;
	unavailable?: boolean;
}

export type TargetDecision = {
	kind: "continue" | "paused" | "passed" | "reported";
	reason: string;
};

export function usableExit(code: number): boolean {
	return Number.isInteger(code) && code >= 0 && code < 126;
}

export function decideTarget(e: TargetEvidence, checked: boolean, remaining: number): TargetDecision {
	const pause = (reason: string): TargetDecision => ({ kind: "paused", reason });
	const code = e.exit;
	if ((e.request && e.unavailable) || (code !== undefined && !usableExit(code))) {
		return pause("tool or check unavailable or interrupted");
	}
	if (e.request) {
		if (e.answer || code === 0) return pause("conflicting continuation request");
		if (remaining <= 0) return pause("continuation limit reached");
		if (!e.fresh) return pause("no new evidence");
		return { kind: "continue", reason: "reassessment requested" };
	}
	if (!e.answer) return pause("no final answer");
	if (!checked) return { kind: "reported", reason: "answer received; no independent check" };
	if (code === undefined) return pause(e.unavailable ? "check unavailable" : "no current result for the exact check");
	if (code !== 0) return pause(`check exited ${code}`);
	return { kind: "passed", reason: "check exited 0; objective not independently assessed" };
}
