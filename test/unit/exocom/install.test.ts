import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { installExocom, type ExocomHost } from "../../../src/exocom/install.ts";
import { commitLedgerEvent, LEDGER_LIMITS, loadLedger } from "../../../src/exocom/ledger.ts";
import { readAll } from "../../../src/exocom/registry.ts";

function makeInstall(agentDir?: string, notifications?: { canDeliver(): boolean; receive(text: string): void }) {
	const registered = new Set<string>();
	const pi = {
		getFlag: () => false,
		registerTool: (tool: { name: string }) => registered.add(tool.name),
		getAllTools: () => Array.from(registered, (name) => ({ name })),
		sendMessage: ({ content }: { content: string }) => notifications?.receive(content),
	} as unknown as ExtensionAPI;
	const host = {
		pi,
		identity: { chosen: false, name: "operator" },
		config: { exocom: agentDir !== undefined },
		controller: { activePersona: undefined },
		lastCtx: undefined,
		disposed: false,
		canDeliverNotifications: () => notifications?.canDeliver() ?? false,
		telemetry: undefined,
		delegationNudge: { reset() {} },
		exocomArgs: {},
		userAgentDir: () => agentDir ?? process.cwd(),
	} as unknown as ExocomHost;
	return installExocom(pi, host);
}

function makeContext(options: {
	sessionId: string;
	idle: boolean;
	percent: number | undefined;
	model?: { provider: string; id: string };
	cwd?: string;
}): ExtensionContext {
	return {
		cwd: options.cwd,
		sessionManager: { getSessionId: () => options.sessionId },
		isIdle: () => options.idle,
		getContextUsage: () => options.percent === undefined ? undefined : { percent: options.percent },
		model: options.model,
	} as unknown as ExtensionContext;
}

test("Exocom telemetry uses Pi's session identity and accepts a current context with no model or usage", () => {
	const exocom = makeInstall();
	const ctx = makeContext({ sessionId: "session-current-1", idle: true, percent: undefined });

	assert.equal(exocom.telemetrySessionId(ctx), "session-current-1");
	assert.notEqual(exocom.telemetrySessionId(ctx), `legacy-${process.pid}`);
	const { color, ...instance } = exocom.currentTelemetryInstance(ctx);
	assert.deepEqual(instance, {
		displayName: "operator",
		persona: "",
		model: "",
		status: "idle",
		pid: process.pid,
		contextPercent: 0,
		exocomEnabled: false,
	});
	assert.equal(typeof color, "string");
});

test("Exocom current telemetry reads required Pi status/context methods and keeps optional model support", () => {
	const exocom = makeInstall();
	const ctx = makeContext({
		sessionId: "session-current-2",
		idle: false,
		percent: 104,
		model: { provider: "provider", id: "model" },
	});
	const instance = exocom.currentTelemetryInstance(ctx);
	assert.equal(instance.model ?? "", "provider/model");
	assert.equal(instance.status, "active");
	assert.equal(instance.contextPercent, 100);
});

test("Exocom stop attempts a contended ledger only once before dropping its registry lease", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-persona-exocom-stop-lock-"));
	const exocom = makeInstall(dir);
	try {
		await exocom.reconcile(makeContext({ sessionId: `stop-lock-${process.pid}`, idle: true, percent: undefined, cwd: dir }));
		assert.ok(exocom.plane, exocom.startupError);
		const ledger = exocom.ledgerFile;
		const scope = exocom.scope!.scopeWorkspaceId;
		for (const work_key of ["a", "b", "c"]) {
			assert.equal(commitLedgerEvent(ledger, {
				kind: "claim", work_key, write_set: [work_key], slice: "test claim", from_session: exocom.sessionId,
				from_name: "operator", msg_id: `claim-${work_key}`, ts: new Date().toISOString(),
			}).ok, true);
		}
		writeFileSync(`${ledger}.lock`, `${process.pid} test-lock\n`, { flag: "wx" });
		const wait = t.mock.method(Atomics, "wait", () => "timed-out" as const);
		try {
			await exocom.stop();
			assert.equal(wait.mock.callCount(), LEDGER_LIMITS.lockAttempts - 1, "stop should spend only one ledger retry window");
		} finally { wait.mock.restore(); }
		assert.equal(exocom.plane, undefined);
		assert.deepEqual(readAll(dir, scope), []);
		assert.equal(loadLedger(ledger).claims.length, 3, "the held lock leaves cleanup to registry liveness reconciliation");
	} finally {
		await exocom.stop();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Exocom discards an ask withdrawn before delivery while keeping open asks and postcards", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-persona-exocom-withdrawn-"));
	let idle = false;
	const delivered: string[] = [];
	const requester = makeInstall(dir);
	const recipient = makeInstall(dir, { canDeliver: () => idle, receive: (text) => delivered.push(text) });
	try {
		await requester.reconcile(makeContext({ sessionId: "requester", idle: true, percent: undefined, cwd: dir }));
		await recipient.reconcile(makeContext({ sessionId: "recipient", idle: false, percent: undefined, cwd: dir }));
		assert.ok(requester.plane, requester.startupError);
		assert.ok(recipient.plane, recipient.startupError);
		const peer = requester.plane.listPeers().find((entry) => entry.session_id === recipient.sessionId);
		assert.ok(peer);
		const base = { from_session: requester.sessionId, from_name: "operator", ts: new Date().toISOString() };
		for (const work_key of ["withdrawn", "open"]) {
			const ask = { ...base, kind: "ask" as const, work_key, ask_id: work_key, to_session: recipient.sessionId,
				msg_id: `ask-${work_key}`, question: `Question for ${work_key}` };
			assert.ok(commitLedgerEvent(requester.ledgerFile, ask).ok);
			await requester.plane.sendSemantic(peer.target, ask);
		}
		await requester.plane.send(peer.target, "An independent postcard");
		assert.equal(recipient.notifier?.peekPending().length, 3);
		assert.ok(commitLedgerEvent(requester.ledgerFile, { ...base, kind: "release", work_key: "withdrawn", msg_id: "release" }).ok);
		idle = true;
		await recipient.notifier?.flushIfIdle();
		assert.equal(delivered.length, 1);
		assert.match(delivered[0]!, /ask_id=open/);
		assert.match(delivered[0]!, /An independent postcard/);
		assert.doesNotMatch(delivered[0]!, /ask_id=withdrawn/);
	} finally {
		await requester.stop();
		await recipient.stop();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Exocom delivers only invitations whose task is still open when the recipient becomes idle", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-persona-exocom-invitations-"));
	let idle = false;
	const delivered: string[] = [];
	const sender = makeInstall(dir);
	const receiver = makeInstall(dir, { canDeliver: () => idle, receive: (text) => delivered.push(text) });
	try {
		await sender.reconcile(makeContext({ sessionId: "sender", idle: true, percent: undefined, cwd: dir }));
		await receiver.reconcile(makeContext({ sessionId: "receiver", idle: false, percent: undefined, cwd: dir }));
		const peer = sender.plane!.listPeers()[0]!;
		const base = { from_session: sender.sessionId, from_name: "operator", ts: new Date().toISOString() };
		for (const work_key of ["taken", "available"]) {
			const task_id = `create-${work_key}`;
			assert.ok(commitLedgerEvent(sender.ledgerFile, { ...base, kind: "task_create", work_key,
				msg_id: task_id, write_set: [], description: `Review ${work_key}` }).ok);
			const offer = { ...base, kind: "offer" as const, work_key, task_id, msg_id: `offer-${work_key}`,
				offer_id: work_key, to_session: peer.session_id, expires_at: new Date(Date.now() + 300_000).toISOString() };
			assert.ok(commitLedgerEvent(sender.ledgerFile, offer).ok);
			await sender.plane!.sendSemantic(peer.target, offer);
		}
		assert.ok(commitLedgerEvent(sender.ledgerFile, { ...base, kind: "task_take", work_key: "taken",
			task_id: "create-taken", msg_id: "take" }).ok);
		idle = true;
		await receiver.notifier!.flushIfIdle();
		assert.equal(delivered.length, 1);
		assert.match(delivered[0]!, /offer=available/);
		assert.doesNotMatch(delivered[0]!, /offer=taken/);
	} finally {
		await sender.stop(); await receiver.stop();
		rmSync(dir, { recursive: true, force: true });
	}
});
