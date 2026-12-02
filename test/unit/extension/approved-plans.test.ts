import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { listApprovedPlans, openApprovedPlan, saveApprovedPlan } from "../../../src/extension/approved-plans.ts";
import { workspaceHash } from "../../../src/exocom/paths.ts";
import { reviewPlanCheckpoint } from "../../../src/extension/plan-checkpoint.ts";
import { waitForFileClaim } from "../../../src/io/file-claim.ts";
import { tempDir } from "../../setup/temp-dir.ts";

test("approved receipts preserve exact text, isolate project and agent profile, and refuse damaged data", () => {
	const oldProfile = process.env.PI_CODING_AGENT_DIR;
	const profile = tempDir("approved-profile-");
	const cwd = tempDir("approved-workspace-");
	try {
		process.env.PI_CODING_AGENT_DIR = profile;
		const text = "  # Restore résumé\r\n\tUse λ\r\n\r\n";
		const saved = saveApprovedPlan(cwd, text);
		assert.equal(saved.id, createHash("sha256").update(text).digest("hex"));
		assert.equal(saveApprovedPlan(cwd, text).id, saved.id);
		assert.deepEqual(listApprovedPlans(cwd).map((p) => p.text), [text]);
		assert.deepEqual(listApprovedPlans(tempDir("approved-other-")), []);
		process.env.PI_CODING_AGENT_DIR = tempDir("approved-other-profile-");
		assert.deepEqual(listApprovedPlans(cwd), []);
		process.env.PI_CODING_AGENT_DIR = profile;
		const dir = join(profile, "persona", "approved-plans");
		const file = join(dir, readdirSync(dir).find((name) => name.endsWith(".json"))!);
		const lock = waitForFileClaim(dir, readdirSync(dir)[0]!.replace(/\.json$/, ""));
		assert.ok(lock);
		try { assert.throws(() => saveApprovedPlan(cwd, "competing writer"), /busy/); }
		finally { lock(); }
		assert.equal(listApprovedPlans(cwd).length, 1);
		const damaged = readFileSync(file, "utf8").replace("résumé", "resume");
		writeFileSync(file, damaged);
		assert.throws(() => listApprovedPlans(cwd), /integrity/);
		assert.throws(() => saveApprovedPlan(cwd, "Another change"), /integrity/);
		assert.equal(readFileSync(file, "utf8"), damaged);
		// A decoder that silently replaces invalid bytes would still match this entry's digest.
		const clean = damaged.replace("resume", "résumé").replaceAll("λ", "�")
			.replace(saved.id, createHash("sha256").update(text.replace("λ", "�")).digest("hex"));
		const parts = clean.split("�");
		writeFileSync(file, Buffer.concat([Buffer.from(parts[0]!), Buffer.from([0xff]), Buffer.from(parts[1]!)]));
		assert.throws(() => listApprovedPlans(cwd), /UTF-8/i);
	} finally {
		if (oldProfile === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = oldProfile;
	}
});

test("archive byte quota evicts complete older snapshots, with one entire large plan admitted", () => {
	const cwd = tempDir("approved-bytes-");
	const body = "\\".repeat(128 * 1024 - 1); // Large JSON escape expansion.
	for (const ending of "ABCDEFGHI") saveApprovedPlan(cwd, body + ending);
	assert.deepEqual(listApprovedPlans(cwd).map((p) => p.text.at(-1)), [..."IHGFEDC"]);
});

test("leaving the branch or stopping while entering a note ignores the late dialog reply", async () => {
	for (const action of ["branch", "stop"]) {
		const cwd = tempDir("late-plan-note-");
		const controller = new AbortController();
		let current = true, selects = 0, inputs = 0;
		const ctx = { cwd, hasUI: true, ui: {
			select: async () => { selects++; return "Add operator note"; },
			input: async () => { inputs++; if (action === "branch") current = false; else controller.abort(); return "Too late"; },
		} } as unknown as ExtensionContext;
		const decision = await reviewPlanCheckpoint(ctx, {
			flow: "check", phase: "plan", next: [], output: "Draft", task: "Review", inheritedNotes: "",
			canOpen: true, signal: controller.signal, isCurrent: () => current,
		});
		assert.equal(selects, 1);
		assert.equal(inputs, 1);
		assert.equal(decision, false);
		assert.deepEqual(listApprovedPlans(cwd), []);
	}
});

test("an invalid or dismissed replacement preserves the reviewed note until the operator removes it", async () => {
	const cwd = tempDir("edit-plan-note-");
	const actions = ["Add operator note", "Replace operator note", "Replace operator note", "Remove operator note", "Save for later"];
	const drafts = ["Original note", "λ".repeat(2049), undefined];
	const warnings: string[] = [];
	const ctx = { cwd, hasUI: true, ui: {
		select: async (title: string, options: string[]) => {
			const action = actions.shift()!;
			assert.ok(options.includes(action));
			assert.equal(title.includes("Original note"), action === "Replace operator note" || action === "Remove operator note");
			return action;
		}, input: async () => drafts.shift(), notify: (msg: string, kind: string) => { if (kind === "warning") warnings.push(msg); },
	} } as unknown as ExtensionContext;
	await reviewPlanCheckpoint(ctx, {
		flow: "check", phase: "plan", next: [], output: "Draft", task: "Review", inheritedNotes: "",
		canOpen: true, signal: new AbortController().signal, isCurrent: () => true,
	});
	assert.deepEqual(actions, []);
	assert.match(warnings.join(" "), /4 KiB/);
	const [plan] = listApprovedPlans(cwd);
	assert.ok(plan);
	assert.equal(plan.operatorNote, undefined);
});

test("operator notes bind the receipt to the exact note and plan and survive archive reopening", () => {
	const cwd = tempDir("approved-note-");
	const plan = "Use the current parser.";
	const note = "Keep the quoted λ column.";
	const plain = saveApprovedPlan(cwd, plan);
	const annotated = saveApprovedPlan(cwd, plan, { operatorNote: note });
	assert.notEqual(plain.id, annotated.id);
	assert.equal(saveApprovedPlan(cwd, plan, { operatorNote: note }).id, annotated.id);
	assert.notEqual(saveApprovedPlan(cwd, plan, { operatorNote: note + " " }).id, annotated.id);
	assert.equal(saveApprovedPlan(cwd, plan, { operatorNote: "λ".repeat(2048) }).operatorNote?.length, 2048);
	assert.notEqual(saveApprovedPlan(cwd, plan, { inheritedNotes: note }).id, annotated.id);
	assert.throws(() => saveApprovedPlan(cwd, "x".repeat(128 * 1024), { inheritedNotes: note }), /128 KiB/);
	for (const invalid of ["λ".repeat(2049), "\ud800", "\x1b[31m", " \t"]) {
		assert.throws(() => saveApprovedPlan(cwd, plan, { operatorNote: invalid }), /operator note/i);
	}
	const records = listApprovedPlans(cwd);
	assert.equal(records.length, 5);
	const reopened = records.find(p => p.id === annotated.id);
	assert.equal(reopened?.text, plan);
	assert.equal(reopened.operatorNote, note);
	const dir = join(process.env.PI_CODING_AGENT_DIR!, "persona", "approved-plans");
	const file = join(dir, workspaceHash(realpathSync(cwd)) + ".json");
	writeFileSync(file, readFileSync(file, "utf8").replaceAll(note, "Tampered"));
	assert.throws(() => listApprovedPlans(cwd), /integrity/);
});

test("retains the most recent 32 distinct approvals and rejects empty and oversized plans without truncation", () => {
	const cwd = tempDir("approved-retention-");
	for (let i = 0; i <= 32; i++) saveApprovedPlan(cwd, "Plan " + i);
	assert.equal(listApprovedPlans(cwd).length, 32);
	saveApprovedPlan(cwd, "Plan 1");
	saveApprovedPlan(cwd, "One more");
	assert.ok(listApprovedPlans(cwd).some((p) => p.text === "Plan 1"));
	assert.ok(!listApprovedPlans(cwd).some((p) => p.text === "Plan 2"));
	assert.throws(() => saveApprovedPlan(cwd, " \n\t"), /empty/);
	assert.throws(() => saveApprovedPlan(cwd, "à".repeat(131072)), /128 KiB/);
	assert.throws(() => saveApprovedPlan(cwd, "\ud800"), /UTF-8/);
	assert.throws(() => saveApprovedPlan(cwd, "Restore \x1b]0;hidden\x07CSV export"), /control/);
	assert.throws(() => saveApprovedPlan(cwd, "Restore\rCSV export"), /control/);
});

test("opening is by receipt and a veto leaves it available without delivering any work", async () => {
	const cwd = tempDir("approved-cancel-");
	const { id } = saveApprovedPlan(cwd, "Only this plan");
	let switches = 0;
	const notes: string[] = [];
	const ctx = { cwd, newSession: async () => { switches++; return { cancelled: true }; },
		ui: { notify: (msg: string) => notes.push(msg) } } as unknown as ExtensionCommandContext;
	await assert.rejects(openApprovedPlan(ctx, "../unapproved"), /receipt/);
	await assert.rejects(openApprovedPlan(ctx, "0".repeat(64)), /found/);
	assert.equal(switches, 0);
	assert.equal(await openApprovedPlan(ctx, id), false);
	assert.equal(switches, 1);
	assert.ok(notes.some((note) => note.includes("/plans " + id)));
	assert.deepEqual(listApprovedPlans(cwd).map((p) => p.id), [id]);
});

test("concurrent commands cannot open two replacement sessions from the same native manager", async () => {
	const cwd = tempDir("approved-switch-race-");
	const { id } = saveApprovedPlan(cwd, "One approved plan");
	const manager = SessionManager.inMemory(cwd);
	let cancel!: () => void;
	const wait = new Promise<void>(resolve => { cancel = resolve; });
	const ctx = { cwd, sessionManager: manager, ui: { notify() {} }, async newSession() { await wait; return { cancelled: true }; } } as unknown as ExtensionCommandContext;
	const first = openApprovedPlan(ctx, id);
	try { await assert.rejects(openApprovedPlan({ ...ctx }, id), /already opening/); }
	finally { cancel(); }
	assert.equal(await first, false);
	assert.equal(await openApprovedPlan(ctx, id), false);
});

test("replacement preserves a preassigned name and reports delivery errors using its fresh context", async () => {
	const cwd = tempDir("approved-delivery-");
	const { id } = saveApprovedPlan(cwd, "Objective\nUpdate the header\n\nPlan\nEdit the title.");
	const manager = SessionManager.inMemory(cwd);
	manager.appendSessionInfo("Manual title");
	const notes: string[] = [];
	const ctx = { cwd, newSession: async (options: NonNullable<Parameters<ExtensionCommandContext["newSession"]>[0]>) => {
		await options.setup!(manager);
		await options.withSession!({ cwd, ui: { notify: (msg: string) => notes.push(msg) },
			sendUserMessage: async () => { throw new Error("provider unavailable"); } } as unknown as Parameters<NonNullable<typeof options.withSession>>[0]);
		return { cancelled: false };
	} } as unknown as ExtensionCommandContext;
	assert.equal(await openApprovedPlan(ctx, id), false);
	assert.equal(manager.getSessionName(), "Manual title");
	assert.ok(notes.some((note) => note.includes("/plans " + id) && note.includes("provider unavailable")));
	assert.equal(listApprovedPlans(cwd)[0]?.id, id);
});
