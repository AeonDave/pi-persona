import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { installExocom, type ExocomHost } from "../../../src/exocom/install.ts";
import { commitLedgerEvent, LEDGER_LIMITS, loadLedger } from "../../../src/exocom/ledger.ts";
import { readAll } from "../../../src/exocom/registry.ts";

function makeInstall(agentDir?: string) {
	const pi = {
		getFlag: () => false,
		registerTool: () => {},
	} as unknown as ExtensionAPI;
	const host = {
		pi,
		identity: { chosen: false, name: "operator" },
		config: { exocom: agentDir !== undefined },
		controller: { activePersona: undefined },
		lastCtx: undefined,
		disposed: false,
		canDeliverNotifications: () => false,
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
