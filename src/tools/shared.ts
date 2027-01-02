/** Result and delivery helpers every tool registration shares. */
const PI_PERSONA_TOOL_ERROR = "__piPersonaToolError";

export function failureDetails<T extends object>(details: T): T & { __piPersonaToolError: true } {
	return { ...details, [PI_PERSONA_TOOL_ERROR]: true };
}

export function piPersonaToolErrorPatch(details: unknown): { isError: true; details: Record<string, unknown> } | undefined {
	if (!details || typeof details !== "object" || Array.isArray(details)) return undefined;
	const record = details as Record<string, unknown>;
	if (record[PI_PERSONA_TOOL_ERROR] !== true) return undefined;
	const clean = { ...record };
	delete clean[PI_PERSONA_TOOL_ERROR];
	return { isError: true, details: clean };
}

/** A headless session (`pi -p`): a launching tool joins its run before returning, because nothing would
 *  deliver a follow-up once the process exits. Interactive (TUI/RPC) sessions launch and return a receipt. */
export function isInline(ctx: { hasUI?: boolean }): boolean {
	return ctx.hasUI !== true;
}

/** The same delivery boundary applies to alarms, watches and jobs before launch. */
export const WAKE_DELIVERY = "Interactive: work on, then end turn. Headless: only wakes before the turn ends.";

/**
 * The closing advice of a `timer`/`monitor` arm result. Headless `pi -p` exits when the turn settles,
 * so a wake lands only if it fires first: ending the turn to wait for one would drop it.
 */
export function armWakeAdvice(ctx: { hasUI?: boolean } | undefined, noun: string, pending: string, interactive: string): string {
	return ctx?.hasUI === false
		? `Headless pi -p: the process exits when this turn settles, so this ${noun} wakes you only if it fires before then. Do not end your turn expecting it; finish inline, or report the ${pending} as pending.`
		: interactive;
}
