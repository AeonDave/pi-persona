/** A worker may register tools after the supervisor checks its grants. Decide coverage
 * over possible names, including ones neither registry has seen yet. */
const MAX_PATTERNS = 128;
const MAX_PATTERN_CHARS = 256;
const MAX_STEPS = 65_536;

/** Unmatched suffixes after consuming one character. A star can consume it and stay
 * in place, or consume nothing and let its successor match. Adjacent stars are folded. */
function advance(suffixes: string[], char: string | undefined, persona: boolean): string[] {
	const next = new Set<string>();
	const wildcard = char === undefined || !/[\n\r\u2028\u2029]/.test(char);
	for (let suffix of suffixes) {
		if (suffix.startsWith("*")) {
			if (wildcard) next.add(suffix);
			suffix = suffix.slice(1);
		}
		if (suffix && (suffix[0] === char || (wildcard && persona && suffix[0] === "?"))) next.add(suffix.slice(1));
	}
	return [...next].sort();
}

function accepts(suffixes: string[]): boolean {
	return suffixes.includes("") || suffixes.includes("*");
}

/** Decide whether each requested Pi star glob is covered by the persona's allow rules
 * and disjoint from its denies. A limit leaves the answer unknown. */
export function coversToolSelectors(requested: string[], allow: string[] | undefined, deny: string[]): boolean | "limit" {
	if (!deny.length && allow === undefined) return true;
	if (requested.length + (allow?.length ?? 0) + deny.length > MAX_PATTERNS) return "limit";
	const patterns = [...requested, ...(allow ?? []), ...deny];
	if (patterns.some(pattern => pattern.length > MAX_PATTERN_CHARS)) return "limit";
	const coversAllow = allow === undefined || requested.every(pattern =>
		allow.includes(pattern) || (allow.includes("*") && !/[\n\r\u2028\u2029]/.test(pattern)));
	if (coversAllow && !deny.length) return true;
	const normalize = (entries: string[]) => [...new Set(entries.map(pattern => pattern.replace(/\*+/g, "*")))].sort();
	type State = [request: string[], allowed: string[], denied: string[]];
	const initial: State = [normalize(requested), coversAllow ? [] : normalize(allow!), normalize(deny)];
	if (accepts(initial[0]) && (accepts(initial[2]) || (!coversAllow && !accepts(initial[1])))) return false;
	// All characters absent from the patterns have identical transitions. Pi treats '?'
	// literally, so include it in the alphabet even when it also appears in persona rules.
	const alphabet: Array<string | undefined> = [...new Set(initial.flat().join("").split("").filter(ch => ch !== "*")), undefined];
	const pending = [initial];
	const seen = new Set([JSON.stringify(initial)]);
	let steps = MAX_STEPS;
	while (pending.length) {
		const [requests, allows, denies] = pending.pop()!;
		for (const char of alphabet) {
			steps -= 1 + requests.length + allows.length + denies.length;
			if (steps < 0) return "limit";
			const nextRequests = advance(requests, char, false);
			if (!nextRequests.length) continue;
			const next: State = [nextRequests, advance(allows, char, true), advance(denies, char, true)];
			if (accepts(nextRequests) && (accepts(next[2]) || (!coversAllow && !accepts(next[1])))) return false;
			const key = JSON.stringify(next);
			if (!seen.has(key)) {
				seen.add(key);
				pending.push(next);
			}
		}
	}
	return true;
}
