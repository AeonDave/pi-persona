import { accessSync, constants, mkdirSync, rmdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { atomicWrite, readBoundedFile, sameSnapshot } from "../persona/settings-store.ts";
import { toolAdvisory, type ToolAdvice } from "./native-tools.ts";

/** Pi 1.12 exposes the merged selection but no setter for defaultTools. Never
 * copy a project/SDK override into the profile, or reserialize unrelated JSON. */
function prepare(advice: ToolAdvice) {
	const { proposal, defaultTools } = advice;
	if (!proposal || JSON.stringify(proposal).length > 1024) return undefined;
	const file = join(resolve(getAgentDir()), "settings.json");
	if (/[\p{Cc}\p{Cf}]/u.test(file)) return undefined;
	const snapshot = readBoundedFile(file);
	const source = snapshot ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot.bytes) : "{}\n";
	const settings: unknown = JSON.parse(source.replace(/^\uFEFF/u, ""));
	if (!settings || typeof settings !== "object" || Array.isArray(settings)) return undefined;
	const current = Object.hasOwn(settings, "defaultTools") ? (settings as Record<string, unknown>).defaultTools : undefined;
	const list = JSON.stringify(proposal);
	if (JSON.stringify(current) === list) return "saved";
	if (JSON.stringify(current) !== JSON.stringify(defaultTools)) return undefined;
	if (snapshot) {
		if (!(snapshot.mode & 0o222n) || (snapshot.mode & 0o7000n)) return undefined;
		accessSync(file, constants.W_OK);
	}
	let next: string;
	if (current === undefined) {
		const end = source.lastIndexOf("}");
		const prefix = source.slice(0, end).trimEnd();
		const eol = source.includes("\r\n") ? "\r\n" : "\n";
		next = `${prefix}${Object.keys(settings).length ? "," : ""}${eol}  "defaultTools": ${list}${eol}${source.slice(end)}`;
	} else {
		// Locate a unique key, not lookalike text inside a string. Ambiguous
		// (including escaped duplicate or nested) keys are for manual review.
		let start: number | undefined;
		for (const token of source.matchAll(/"(?:[^"\\]|\\.)*"/gu)) {
			if (JSON.parse(token[0]) !== "defaultTools") continue;
			const after = token.index + token[0].length;
			const colon = /^\s*:\s*/u.exec(source.slice(after));
			if (!colon) continue;
			if (start !== undefined) return undefined;
			start = after + colon[0].length;
		}
		if (start === undefined || source[start] !== "[") return undefined;
		// Valid additions contain no brackets, even when JSON-escaped.
		next = source.slice(0, start) + list + source.slice(source.indexOf("]", start) + 1);
	}
	return { file, snapshot, next, fragment: `{"defaultTools":${list}}` };
}

const PENDING = "Pi tool defaults already saved. Use /reload when ready or restart Pi.";

export function toolDiagnostics(advice: ToolAdvice): string[] {
	const lines: string[] = [];
	const preferred = advice.applicablePreferences;
	if (preferred) lines.push(`preferred tools: ${preferred.join(", ") || "none"} (active: ${preferred.filter(n => advice.active.includes(n)).join(", ") || "none"})`);
	for (const key of ["active", "inactive", "denied", "unavailable", "indirect"] as const) {
		if (advice[key].length) lines.push(`tool recommendations · ${key}: ${advice[key].join(", ")}`);
	}
	if (advice.restriction) lines.push(`${advice.restriction}. No automatic changes.`);
	if (advice.optionalSearch) lines.push("Optional: tool_search discovers deferred tools. Not added by /doctor fix.");
	let plan: ReturnType<typeof prepare>;
	try { plan = prepare(advice); } catch { /* Never display settings contents or JSON parser excerpts. */ }
	if (plan === "saved") return [...lines, PENDING];
	const advisory = toolAdvisory(advice);
	if (advisory) lines.push(advisory);
	if (advice.codemodeWarning) lines.push(advice.codemodeWarning);
	if (plan) lines.push(`Pi user settings (built-ins only; merge this field or preview /doctor fix): ${plan.fragment}`);
	else if (advice.proposal) lines.push("Review Pi settings manually: user and effective defaults differ or the file cannot be safely patched.");
	return lines;
}

/** An operator gesture only. Never activate tools, reload Pi, or dispatch a prompt. */
export async function fixToolDefaults(ctx: ExtensionContext, current: () => ToolAdvice | undefined): Promise<void> {
	if (!ctx.hasUI || ctx.mode !== "tui") {
		ctx.ui.notify("/doctor fix requires an interactive TUI. No changes.", "warning");
		return;
	}
	try {
		const advice = current();
		if (!advice?.proposal) {
			ctx.ui.notify(`${advice?.restriction ?? "No eligible built-in additions"}. No changes. See /doctor.`, "info");
			return;
		}
		const plan = prepare(advice);
		if (plan === "saved") return ctx.ui.notify(PENDING, "info");
		if (!plan) {
			ctx.ui.notify("Check Pi user and project settings or /reload before retrying. No changes.", "warning");
			return;
		}
		const apply = "Apply to user settings";
		const answer = await ctx.ui.select([
			"Change Pi tool defaults for all projects using this profile?", plan.file,
			`Before: ${JSON.stringify(advice.defaultTools) ?? "implicit (keep native additions)"}`,
			`After: ${plan.fragment}`,
			...(advice.codemodeWarning ? [advice.codemodeWarning] : []),
			"Applies to workers inheriting defaults too. No permission changes or automatic reload.",
		].join("\n"), ["Cancel", apply], { blockedKind: "permission" });
		if (answer !== apply) return;
		const latest = current();
		if (!latest || JSON.stringify(latest) !== JSON.stringify(advice) || join(resolve(getAgentDir()), "settings.json") !== plan.file) {
			ctx.ui.notify("Session or tool selection changed. Run /doctor again. No changes.", "warning");
			return;
		}
		// Same exclusive directory as Pi's proper-lockfile (realpath: false).
		// Fail on contention; never steal a lock or hold it across the dialog.
		const lock = `${plan.file}.lock`;
		mkdirSync(lock);
		try {
			const checked = prepare(latest);
			if (!checked || checked === "saved" || checked.file !== plan.file ||
				(plan.snapshot ? !checked.snapshot || !sameSnapshot(plan.snapshot, checked.snapshot) : checked.snapshot)) {
				ctx.ui.notify("Pi settings changed during review. No changes. Run /doctor again.", "warning");
				return;
			}
			atomicWrite(plan.file, plan.next, {}, !plan.snapshot, plan.snapshot);
		} finally {
			rmdirSync(lock);
		}
		ctx.ui.notify("Pi user defaultTools saved. Use /reload when ready or restart Pi.", "info");
	} catch {
		ctx.ui.notify("Could not confirm the update. Check that Pi settings are valid, writable and not busy. Inspect settings before retrying.", "warning");
	}
}
