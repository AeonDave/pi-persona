/** Background event sources: one executable, explicit argv, bounded session lifetime. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { renderWakeToolCall, wakeCallBody } from "../ui/wake-tool-call.ts";
import type { MonitorManager } from "../core/monitor.ts";
import { armWakeAdvice, failureDetails } from "../extension/shared.ts";
import { compactInlineText } from "../ui/presentation.ts";
import { renderProcessStartResult } from "../ui/process-start-result.ts";
import type { MonitorArchive } from "../monitor/archive.ts";
import { renderProcessLog } from "../monitor/log.ts";

export interface MonitorToolDeps {
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	canRun(): boolean;
	monitors: Pick<MonitorManager, "arm" | "list" | "cancel">;
	archive?: Pick<MonitorArchive, "result" | "list">;
}

export function registerMonitorTool(pi: ExtensionAPI, d: MonitorToolDeps): void {
	pi.registerTool({
		name: "monitor",
		label: "Monitor",
		description: "Watch a file, log or system event with a background program. arm starts command (an executable, no implicit shell) with args in the workspace and wakes you on each nonempty stdout line, so write an adapter that prints only relevant changes. A job's completion is `script`, a fixed time is `timer`; sub-agents and Exocom wake you on their own. Returns at once: work on, then end your turn, and never poll result to wait. Needs monitor AND bash permission. Default one event and a ten-minute deadline; at most eight monitors, twenty events each, twenty-four hours. list shows active watches; result without id lists the session's retained logs (every branch), with id reads a bounded log and outcome (also after reload/resume), full=true the whole retained capture, without consuming a queued wake. cancel stops the process tree and its queued wakes. Watches stop on session shutdown/reload; a headless `pi -p` run exits after its turn.",
		parameters: Type.Object({
			action: Type.Union([Type.Literal("arm"), Type.Literal("list"), Type.Literal("cancel"), Type.Literal("result")]),
			command: Type.Optional(Type.String({ minLength: 1, maxLength: 4096, description: "arm: executable, e.g. node, python or powershell.exe. Use args for script paths and arguments. Required." })),
			args: Type.Optional(Type.Array(Type.String({ maxLength: 8192 }), { maxItems: 64, description: "arm: literal argv (at most 64 arguments of 8192 characters, 24000 in total). For shell syntax, launch a shell with a script file." })),
			label: Type.Optional(Type.String({ minLength: 1, maxLength: 120, description: "arm: short purpose, e.g. build finished or new application error. Required." })),
			timeoutSeconds: Type.Optional(Type.Number({ minimum: 1, maximum: 86400, description: "arm: lifetime deadline, default 600 seconds. Expiry stops the process and reports a timeout." })),
			maxEvents: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "arm: stop after this many distinct event lines, default 1." })),
			id: Type.Optional(Type.String({ minLength: 1, description: "cancel/result: monitor id returned by arm; omit for result to list retained logs." })),
			full: Type.Optional(Type.Boolean({ description: "result: show the complete bounded capture instead of a short tail. Never recovers output already truncated by retention." })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			d.lastCtx = ctx;
			const fail = (text: string) => ({ content: [{ type: "text" as const, text }], details: failureDetails({ ok: false }), isError: true });
			if (params.action === "result") {
				if (!d.archive) return fail("Monitor logs are unavailable in this session.");
				if (params.id === undefined) {
					const records = d.archive.list();
					return { content: [{ type: "text" as const, text: records.length
						? records.map((r) => `${compactInlineText(r.entry.id)} (${compactInlineText(r.entry.label)}) — ${r.outcome}${r.storageWarning ? "; storage limited" : ""}`).join("\n")
						: "No retained monitor logs in this session." }], details: { ok: true, count: records.length } };
				}
				const record = d.archive.result(params.id);
				if (!record) return fail(`Monitor log unavailable for ${compactInlineText(params.id)}; it may predate logging or have exceeded session retention. Use result without id to list available logs.`);
				return { content: [{ type: "text" as const, text: renderProcessLog(record, params.full === true) }], details: { ok: true, id: record.entry.id, outcome: record.outcome, truncated: record.truncated } };
			}
			if (params.action === "list") {
				const entries = d.monitors.list();
				return { content: [{ type: "text" as const, text: entries.length ? entries.map((e) => `${e.id} (${compactInlineText(e.label, { maxChars: 120 })}) — deadline ${new Date(e.expiresAtEpochMs).toISOString()}`).join("\n") : "No active monitors." }], details: { ok: true, count: entries.length } };
			}
			if (params.action === "cancel") {
				if (typeof params.id !== "string" || !params.id.trim()) return fail("monitor cancel needs { id } from arm or list.");
				const cancelled = d.monitors.cancel(params.id);
				return { content: [{ type: "text" as const, text: cancelled ? `Cancelled ${params.id}; its queued events were removed.` : `No active monitor or queued event for ${params.id}.` }], details: { ok: true, cancelled } };
			}
			if (params.action !== "arm") return fail("monitor action must be arm, list, result or cancel.");
			if (!d.canRun()) return fail("monitor arm requires both monitor and bash permission for the active persona.");
			if (signal?.aborted) return fail("monitor arm cancelled before launch.");
			if ((params as { mode?: unknown }).mode !== undefined) return fail("monitor arm takes no mode: it wakes on stdout lines. To be woken when a job exits, use script.");
			if (typeof params.command !== "string" || !params.command.trim() || typeof params.label !== "string" || !params.label.trim()) return fail("monitor arm needs { command, label }.");
			if (params.args !== undefined && (!Array.isArray(params.args) || !params.args.every((v) => typeof v === "string"))) return fail("monitor args must be an array of literal strings.");
			if (params.timeoutSeconds !== undefined && (!Number.isFinite(params.timeoutSeconds) || params.timeoutSeconds < 1 || params.timeoutSeconds > 86400)) return fail("monitor timeoutSeconds must be between 1 and 86400.");
			if (params.maxEvents !== undefined && (!Number.isInteger(params.maxEvents) || params.maxEvents < 1 || params.maxEvents > 20)) return fail("monitor maxEvents must be an integer between 1 and 20.");
			const result = d.monitors.arm({
				command: params.command, label: params.label, mode: "output", cwd: ctx.cwd,
				...(params.args !== undefined ? { args: params.args } : {}),
				...(params.timeoutSeconds !== undefined ? { timeoutMs: Math.round(params.timeoutSeconds * 1000) } : {}),
				...(params.maxEvents !== undefined ? { maxEvents: params.maxEvents } : {}),
			});
			if (!result.ok) return fail(result.error);
			return { content: [{ type: "text" as const, text: `Armed ${result.entry.id} (${compactInlineText(result.entry.label, { maxChars: 120 })}); wakes on relevant stdout lines. Deadline ${new Date(result.entry.expiresAtEpochMs).toISOString()}. ${armWakeAdvice(ctx, "watch", "condition", "Keep this session open. Continue independent work, or end your turn; it wakes you by itself, so never sleep, poll, or arm a `timer` to wait for it.")}` }], details: { ok: true, id: result.entry.id, expiresAtEpochMs: result.entry.expiresAtEpochMs, label: compactInlineText(result.entry.label, { maxChars: 120 }) } };
		},
		renderCall(args, theme, context) {
			return renderWakeToolCall("monitor", args, theme, context);
		},
		renderResult(result, { expanded }, theme, context) {
			const details = (result.details ?? {}) as { ok?: boolean; label?: string; expiresAtEpochMs?: number };
			// A successful arm always had a label, and the call line above already shows it.
			return renderProcessStartResult(result, { expanded, hasDetails: !!context?.isError && !!wakeCallBody("monitor", context.args) }, theme, context,
				typeof details.label === "string"
					? { verb: "armed", ...(details.expiresAtEpochMs === undefined ? {} : { expiresAtEpochMs: details.expiresAtEpochMs }) }
					: undefined);
		},
	});
}
