import timers from "node:timers/promises";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";

/** Match Pi's codemode deadline. A flow calls tools by their exact registered names. */
const CONNECTION_MS = 60_000;

/** Only a missing tool in a connecting namespace has to wait. A namespace can itself
 * contain "__" (for instance mcp__docs), so the most specific prefix wins. */
export function pendingFlowTool(
	pi: Pick<ExtensionAPI, "getPendingNamespaces">,
	ctx: Pick<ExtensionToolContext, "tools">,
	name: string,
): Promise<void> | undefined {
	if (!name.includes("__")) return undefined;
	const pending = pi.getPendingNamespaces();
	let match: (typeof pending)[number] | undefined;
	for (const entry of pending) {
		const prefix = entry.namespace.name;
		if (prefix.length > (match?.namespace.name.length ?? 0) && name.startsWith(`${prefix}__`)) match = entry;
	}
	// A reconnecting server can still have hidden entries in getAllTools().
	if (!match || ctx.tools.some((tool) => tool.name === name)) return undefined;
	return match.ready;
}

/** A connection failure belongs to this call. Stopping the run cancels only its wait,
 * never the shared connection. Clear the deadline as soon as the connection settles. */
export async function waitForFlowTool(ready: Promise<void>, signal: AbortSignal): Promise<void | string> {
	const deadline = new AbortController();
	try {
		return await Promise.race([
			ready,
			timers.setTimeout(CONNECTION_MS, "still connecting after 60 seconds", { signal: AbortSignal.any([signal, deadline.signal]) }),
		]);
	} catch (error) {
		signal.throwIfAborted();
		return error instanceof Error ? error.message : String(error);
	} finally {
		deadline.abort();
	}
}
