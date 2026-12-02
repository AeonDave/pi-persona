import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { fenceUntrusted } from "../core/fence.ts";
import { approvedPlanIssue, formatOperatorNote, operatorNoteIssue } from "../core/plan-approval.ts";
import { workspaceHash } from "../exocom/paths.ts";
import { waitForFileClaim } from "../io/file-claim.ts";
import { compactInlineText } from "../ui/presentation.ts";
import { userAgentDir } from "./agent-dir.ts";

interface ApprovalNotes {
	readonly inheritedNotes?: string;
	readonly operatorNote?: string;
}
export interface ApprovedPlan extends ApprovalNotes { readonly id: string; readonly text: string; readonly savedAt: number }

const MAX_PLANS = 32;
const MAX_STORE_BYTES = 2 * 1024 * 1024;
const receiptId = /^[0-9a-f]{64}$/;
function approvalHash(text: string, { inheritedNotes, operatorNote }: ApprovalNotes): string {
	const hash = createHash("sha256").update(text);
	// Validated fields exclude NUL. Tagged boundaries bind each part and keep plain receipts stable.
	if (inheritedNotes !== undefined) hash.update("\0inherited\0").update(inheritedNotes);
	if (operatorNote !== undefined) hash.update("\0note\0").update(operatorNote);
	return hash.digest("hex");
}

function scopeOf(cwd: string): string { return workspaceHash(realpathSync(cwd)); }
function storeFile(scope: string): string { return join(userAgentDir(), "persona", "approved-plans", scope + ".json"); }

function readPlans(file: string, scope: string): ApprovedPlan[] {
	// The profile's persona directory may intentionally be linked. The archive underneath is ours.
	const directory = lstatSync(dirname(file), { throwIfNoEntry: false });
	if (!directory) return [];
	if (!directory.isDirectory()) throw new Error("Invalid approved-plan archive directory.");
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return [];
	if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_STORE_BYTES) throw new Error("Invalid approved-plan archive file.");
	const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
	let bytes: Buffer;
	try {
		const current = fstatSync(fd);
		if (!current.isFile() || current.nlink !== 1 || current.size > MAX_STORE_BYTES) throw new Error("Invalid approved-plan archive file.");
		bytes = Buffer.alloc(current.size);
		for (let offset = 0; offset < bytes.length;) {
			const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
			if (!count) throw new Error("Incomplete approved-plan archive.");
			offset += count;
		}
	} finally { closeSync(fd); }
	const archive = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
	if (archive?.version !== 1 || archive.scope !== scope || !Array.isArray(archive.plans) || archive.plans.length > MAX_PLANS) {
		throw new Error("Invalid approved-plan archive format or workspace.");
	}
	const seen = new Set<string>();
	for (const plan of archive.plans) {
		if (typeof plan?.text !== "string" || approvedPlanIssue(plan.text, plan.inheritedNotes) ||
			(plan.operatorNote !== undefined && operatorNoteIssue(plan.operatorNote)) || approvalHash(plan.text, plan) !== plan.id ||
			!Number.isSafeInteger(plan.savedAt) || !Number.isFinite(new Date(plan.savedAt).getTime()) || seen.has(plan.id)) {
			throw new Error("Approved-plan archive failed its integrity check.");
		}
		seen.add(plan.id);
	}
	return archive.plans;
}

/** Most recently approved first. Listing never creates an archive. */
export function listApprovedPlans(cwd: string): ApprovedPlan[] {
	const scope = scopeOf(cwd);
	return readPlans(storeFile(scope), scope);
}

/** Called only after the operator selects a handoff for this exact snapshot. */
export function saveApprovedPlan(cwd: string, text: string, { operatorNote, inheritedNotes }: ApprovalNotes = {}): ApprovedPlan {
	const issue = approvedPlanIssue(text, inheritedNotes) ?? (operatorNote === undefined ? undefined : operatorNoteIssue(operatorNote));
	if (issue) throw new Error(issue);
	const scope = scopeOf(cwd);
	const file = storeFile(scope);
	const dir = dirname(file);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (!lstatSync(dir).isDirectory()) throw new Error("Invalid approved-plan archive directory.");
	const release = waitForFileClaim(dir, scope, 300);
	if (!release) throw new Error("Approved-plan archive is busy. Try saving again.");
	try {
		const existing = readPlans(file, scope);
		const notes = { ...(inheritedNotes !== undefined ? { inheritedNotes } : {}), ...(operatorNote !== undefined ? { operatorNote } : {}) };
		const plan = { id: approvalHash(text, notes), text, ...notes, savedAt: Date.now() };
		const plans = [plan, ...existing.filter((entry) => entry.id !== plan.id)].slice(0, MAX_PLANS);
		let payload = JSON.stringify({ version: 1, scope, plans });
		while (Buffer.byteLength(payload) > MAX_STORE_BYTES) {
			plans.pop();
			payload = JSON.stringify({ version: 1, scope, plans });
		}
		const temp = file + "." + randomUUID() + ".tmp";
		const fd = openSync(temp, "wx", 0o600);
		try {
			try { writeFileSync(fd, Buffer.from(payload), { flush: true }); }
			finally { closeSync(fd); }
			renameSync(temp, file);
		} finally {
			try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
		}
		return plan;
	} finally { release(); }
}

function title(plan: ApprovedPlan): string {
	for (const line of plan.text.split(/\r\n?|\n/)) {
		const candidate = compactInlineText(line, { maxChars: 72 }).replace(/^#{1,6}\s+/, "");
		if (candidate && !/^(?:objective|plan):?$/i.test(candidate)) return candidate;
	}
	return plan.id.slice(0, 12);
}

/** The operator command starts one normal user turn on Pi's replacement session. */
const switchingSessions = new WeakSet<object>();
export async function openApprovedPlan(ctx: ExtensionCommandContext, id: string): Promise<boolean> {
	const owner = ctx.sessionManager ?? ctx;
	if (switchingSessions.has(owner)) throw new Error("An approved plan is already opening in this session.");
	switchingSessions.add(owner);
	try { return await startApprovedPlan(ctx, id); }
	finally { switchingSessions.delete(owner); }
}

async function startApprovedPlan(ctx: ExtensionCommandContext, id: string): Promise<boolean> {
	if (!receiptId.test(id)) throw new Error("Expected a full SHA-256 approved-plan receipt. Open /plans to select one.");
	const scope = scopeOf(ctx.cwd);
	const plan = readPlans(storeFile(scope), scope).find((entry) => entry.id === id);
	if (!plan) throw new Error("Approved plan not found in this workspace and profile. Open /plans to view retained plans.");
	const retry = "/plans " + plan.id;
	let delivered = false;
	const result = await ctx.newSession({
		setup: async (manager) => {
			if (scopeOf(manager.getCwd()) !== scope) throw new Error("Replacement session workspace changed.");
			if (!manager.getSessionName()) manager.appendSessionInfo("Plan · " + title(plan));
		},
		withSession: async (fresh) => {
			try {
				if (scopeOf(fresh.cwd) !== scope) throw new Error("Replacement session workspace changed.");
				const prompt = [
					"Implement the operator-approved plan below. Preserve its scope, decisions, constraints, and verification steps. Use the tools available in this session.\nApproved plan SHA-256: " + plan.id,
					fenceUntrusted(plan.text), plan.inheritedNotes, plan.operatorNote && formatOperatorNote(plan.operatorNote),
				].filter(Boolean).join("\n\n");
				await fresh.sendUserMessage(prompt, { expandPromptTemplates: false });
				delivered = true;
			} catch (error) { fresh.ui.notify("Approved-plan delivery failed. Reopen with " + retry + ". " + compactInlineText(String(error)), "error"); }
		},
	});
	if (result.cancelled) ctx.ui.notify("Session switch cancelled. Reopen with " + retry, "info");
	return !result.cancelled && delivered;
}

export function registerApprovedPlansCommand(pi: Pick<ExtensionAPI, "registerCommand">,
	canOpen?: (ctx: ExtensionCommandContext, id: string) => boolean,
	choose?: (ctx: ExtensionCommandContext, title: string, options: string[]) => Promise<string | undefined>): void {
	pi.registerCommand("plans", {
		description: "Implement a saved approved plan in a fresh session: /plans [receipt]",
		handler: async (args, ctx) => {
			try {
				let id = args.trim();
				if (!id) {
					if (canOpen && !canOpen(ctx, "")) return;
					const plans = listApprovedPlans(ctx.cwd);
					if (!plans.length) { ctx.ui.notify("No approved plans saved for this workspace.", "info"); return; }
					const choices = plans.map((p) => {
						const note = p.operatorNote ?? p.inheritedNotes;
						return title(p) + (note ? " · Note: " + compactInlineText(note, { maxChars: 48 }) : "") + " · " + new Date(p.savedAt).toISOString() + " · " + p.id.slice(0, 12);
					});
					const prompt = "Implement an approved plan in a new session";
					const selected = choose ? await choose(ctx, prompt, choices) : await ctx.ui.select(prompt, choices);
					if (selected === undefined) return;
					const plan = plans[choices.indexOf(selected)];
					if (!plan) return;
					id = plan.id;
				}
				if (!canOpen || canOpen(ctx, id)) await openApprovedPlan(ctx, id);
			} catch (error) { ctx.ui.notify("Could not open the approved plan. " + compactInlineText(String(error)) + " Use /plans to reopen a retained plan.", "error"); }
		},
	});
}
