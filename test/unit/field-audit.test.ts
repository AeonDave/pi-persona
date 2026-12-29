import assert from "node:assert/strict";
import { test } from "node:test";
import { auditFieldStudy } from "../../scripts/field-audit.ts";
import { fieldCheck, fieldCheckTool } from "../../scripts/lib/field-check.ts";
import refusals from "../../scripts/lib/field-refusals.json" with { type: "json" };
import study from "../../scripts/lib/field-study.json" with { type: "json" };

test("account for every attempt exactly once without converting disk correctness to success", () => {
	const { attempts, summaries } = auditFieldStudy();
	assert.equal(new Set(attempts.map(t => t.id)).size, 538);
	assert.equal(attempts.length, 538);
	assert.equal(attempts.reduce((n, t) => n + t.calls, 0), 2237);
	for (const [panel, total, clean, recovered, refused, wrong, stopped] of [
		["professional", 108, 88, 3, 8, 6, 3], ["chat", 30, 19, 0, 2, 9, 0],
		["initial", 240, 148, 1, 70, 16, 5], ["holdout", 160, 132, 3, 11, 14, 0],
	] as const) {
		const rows = attempts.filter(t => t.panel === panel);
		assert.equal(rows.length, total);
		assert.deepEqual(["clean", "recovered", "refused", "wrong", "stopped"].map(status => rows.filter(t => t.status === status).length),
			[clean, recovered, refused, wrong, stopped]);
	}
	const arm = summaries.find(r => r.panel === "holdout" && r.arm === "current")!;
	assert.deepEqual([arm.total, arm.clean, arm.final, arm.disk, arm.calls], [32, 23, 24, 29, 143]);
	const losses = attempts.filter(t => t.panel === "holdout" && t.arm === "current" && t.disk && t.status === "refused");
	assert.deepEqual(losses.map(t => t.id).sort(), ["ci", "notify", "refund", "rota", "stock"].map(id => `holdout/luna/current/${id}`));
	assert.ok(losses.every(t => t.reason === "numeric-timeout" && t.verification === "unknown"));
	for (const loss of losses) {
		assert.ok(loss.proposals?.lastMutation);
		assert.equal(loss.proposals.lastMutation + 1, loss.proposals.stop);
		assert.deepEqual(loss.proposals.bash, loss.id.endsWith("/ci") ? [3] : []);
		assert.equal(loss.toolErrors, Number(loss.id.endsWith("/ci")));
	}
	assert.equal(attempts.filter(t => t.verification === "unknown").length, 400);
	assert.equal(attempts.filter(t => t.proposals).length, 81);
	assert.equal(attempts.filter(t => t.pricing === "provider").reduce((n, t) => n + t.calls, 0), 659);
	assert.equal(losses.reduce((n, t) => n + t.calls, 0), 21);
	assert.equal(losses.reduce((n, t) => n + t.ms, 0), 47312);
	assert.equal(attempts.filter(t => t.reason === "bash-unknown").length, 49);
	assert.equal(attempts.filter(t => t.reason === "object-timeout").length, 6, "typeof object does not identify null");
	assert.equal(attempts.filter(t => t.panel === "initial" && t.disk && t.status === "refused").length, 50);
});

test("Luna: reconcile screened Bash proposals, distinguish refusals with a prior error or no file", () => {
	const { attempts } = auditFieldStudy();
	const trials = study.work.find(t => t.panel === "holdout" && t.key === "luna")!.trials;
	for (const [arm, admitted, nulls, denied, correct, cleanEligible] of [
		["current", 4, 4, 5, 5, 4], ["release", 5, 5, 3, 2, 2], ["pi", 6, 6, 2, 0, 0],
		["oppi", 10, 0, 0, 0, 0], ["loop", 10, 0, 0, 0, 0],
	] as const) {
		const blocked = attempts.filter(t => t.id.startsWith(`holdout/luna/${arm}/`) && t.reason === "numeric-timeout");
		assert.equal(blocked.length, denied);
		assert.equal(blocked.filter(t => t.disk).length, correct);
		assert.equal(blocked.filter(t => t.disk && !t.toolErrors).length, cleanEligible);
		const cases = trials.filter(t => t[1] === arm);
		const counts = refusals.lunaHoldout.admittedBash[arm];
		assert.deepEqual(cases.map(t => t[0]), refusals.lunaHoldout.tasks);
		assert.equal(counts.reduce((n, count) => n + count, 0), admitted);
		assert.equal(cases.reduce((n, t) => n + Number(t[10]), 0), nulls);
		for (const [i, t] of cases.entries()) assert.ok(Number(t[10]) <= counts[i]!);
	}
});

test("field check admits only the fixed command; null is omission, not permission to normalize other invalid proposals", () => {
	const command = "node check.cjs";
	const screenCheck = (args: Record<string, unknown>) => fieldCheck(args).admitted;
	assert.deepEqual(screenCheck({ command }), { command });
	assert.deepEqual(screenCheck({ command, timeout: null }), { command });
	for (const timeout of [1, 30, 300]) assert.deepEqual(screenCheck({ command, timeout }), { command, timeout });
	for (const timeout of [0, -1, 1.5, 301, "10", {}, true]) assert.equal(screenCheck({ command, timeout }), undefined);
	for (const invalid of [{ command: "node other.cjs" }, { command, extra: true }, { command: command + " --version" }]) {
		assert.equal(screenCheck(invalid), undefined);
	}
	const rejected = fieldCheck({ command, timeout: 120000, extra: true });
	assert.deepEqual(rejected.keys, ["command", "extra", "timeout"]);
	assert.equal(rejected.seconds, 120000);
	assert.equal(rejected.kind, "over");
	assert.equal(rejected.extra, true);
	assert.equal(rejected.admitted, undefined);
	assert.equal(fieldCheck({ command }).kind, "omitted");
	assert.equal(fieldCheck({ command, timeout: null }).kind, "null");
	assert.equal(fieldCheck({ cmd: command }, true).admitted?.command, command);
	assert.equal(fieldCheck({ cmd: command }).admitted, undefined);
	assert.equal(fieldCheck({ cmd: command, command }, true).admitted, undefined);
	const bash = { name: "bash", description: "Run it", parameters: { type: "object" as const, properties: {} } };
	const shown = fieldCheckTool(bash);
	assert.match(shown.description, /Numeric timeout policy: integer seconds from 1 to 300\./);
	assert.equal(shown.parameters, bash.parameters);
	assert.equal(bash.description, "Run it");
	assert.deepEqual(fieldCheckTool(shown), shown);
	assert.equal(fieldCheckTool({ ...bash, name: "read" }).description, "Run it");
});
