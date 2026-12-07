/** `models` tool — discover/search model ids. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Text } from "@earendil-works/pi-tui";
import { renderPendingCall } from "../ui/pending-call.ts";
import { compactInlineText } from "../ui/presentation.ts";
import { renderLiteralToolResult } from "../ui/literal-tool-result.ts";
import { expandDetailHint } from "../extension/shared.ts";

export interface ModelsToolDeps {
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	searchModels(ctx: ExtensionContext, query?: string): { lines: string[]; total: number; capped: boolean; shortlist: boolean };
}

export function registerModelsTool(pi: ExtensionAPI, d: ModelsToolDeps): void {
	// ── /models + a `models` tool — discover/search model ids ─────────────────────
	pi.registerTool({
		name: "models",
		label: "Models",
		description: [
			"Look up model ids (provider/id) for a worker's `model`. No query: your current model, then nearby",
			"family/version candidates of the same provider, cheapest band first. A query searches the whole",
			"catalog, older models and snapshots included. ★ marks your session provider; a listed model is",
			"not proof your account can use it. cost:low/medium/high ranks advertised API prices within one",
			"provider (unknown = no price data): a cost band, not quality, speed or effort.",
			"Never switch provider or billing route unless the user asked.",
		].join(" "),
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "Search the full catalog by substring (provider or id), e.g. 'sonnet'; omit for the current-first shortlist" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			d.lastCtx = ctx;
			const { lines, total, capped, shortlist } = d.searchModels(ctx, params.query);
			const showing = shortlist || capped ? ` (showing ${lines.length} ${shortlist ? "nearby family/version candidates" : "matches"})` : "";
			const text = lines.length
				? `${total} catalog model(s)${showing}; ★ = session provider, (you) = current model. Account support may vary.${shortlist || capped ? " Query searches the full catalog." : ""}\n${lines.join("\n")}`
				: `no models match "${params.query ?? ""}"`;
			return { content: [{ type: "text", text }], details: { total, shown: lines.length, shortlist }, isError: false };
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("models", theme, context);
			if (pending) return pending;
			const query = compactInlineText(args.query ?? "(shortlist)", { maxChars: 96 }) || "(shortlist)";
			return new Text(`${theme.fg("toolTitle", theme.bold("models "))}${theme.fg("dim", query)}`, 0, 0);
		},
		renderResult(result, { expanded }, theme, context) {
			// The catalog itself is literal data: the shared renderer bounds it collapsed and
			// shows the complete sanitized listing expanded.
			const failed = context?.isError ?? result.isError ?? false;
			const { total, shown, shortlist } = (result.details ?? {}) as { total?: number; shown?: number; shortlist?: boolean };
			if (expanded || failed || typeof total !== "number" || !Number.isFinite(total) || typeof shown !== "number" || !Number.isFinite(shown)) {
				return renderLiteralToolResult(result, { expanded }, theme, context);
			}
			const summary = shown === 0
				? "no catalog matches"
				: `${total} catalog model${total === 1 ? "" : "s"} · showing ${shown}${shortlist ? ` nearby candidate${shown === 1 ? "" : "s"}` : ` match${shown === 1 ? "" : "es"}`}`;
			// The call line above already says "models <query>"; the receipt carries only the counts.
			const hint = shown ? `\n${theme.fg("dim", expandDetailHint(context))}` : "";
			return new Text(theme.fg("accent", compactInlineText(summary, { maxChars: 96 })) + hint, 0, 0);
		},
	});
}
