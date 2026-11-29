/**
 * Recover the optional value form Pi's extension-flag API cannot currently expose.
 *
 * Pi registers `exocom` as a boolean so the established bare `--exocom` keeps working.
 * Its CLI parser accepts `--exocom=<value>`, but boolean flag validation intentionally
 * collapses that value to `true`. Only the equals form carries a join code.
 * Enablement still flows through Pi's registered flag/config.
 */

import { parseArgs } from "@earendil-works/pi-coding-agent";
import { piCliArgs } from "../extension/pi-cli-args.ts";

export interface ExocomArgSelection {
	joinCode?: string;
	error?: string;
}

const CODE = /^[0-9A-Za-z]{4}$/;
const JOIN_OPTION = "--exocom=";
// NUL cannot occur in a process argument. A unique key for each occurrence keeps
// Pi's map from overwriting repeated codes while Pi still decides what is an option.
const INTERNAL_JOIN_PREFIX = "\0exocom-";

export function parseExocomArgv(argv: readonly string[]): ExocomArgSelection {
	const args = piCliArgs(argv);
	if (!args.some((arg) => arg.startsWith(JOIN_OPTION))) return {};
	const tagged = args.map((arg, index) => arg.startsWith(JOIN_OPTION)
		? `--${INTERNAL_JOIN_PREFIX}${index}=${arg.slice(JOIN_OPTION.length)}`
		: arg);
	const explicit = new Set<string>();
	for (const [key, value] of parseArgs(tagged).unknownFlags) {
		if (!key.startsWith(INTERNAL_JOIN_PREFIX) || typeof value !== "string") continue;
		if (!CODE.test(value)) {
			return { error: "--exocom join code must be exactly 4 Base62 characters (0-9, A-Z, a-z)" };
		}
		explicit.add(value);
	}
	if (explicit.size > 1) return { error: "conflicting --exocom join codes" };
	const [joinCode] = explicit;
	return joinCode === undefined ? {} : { joinCode };
}
