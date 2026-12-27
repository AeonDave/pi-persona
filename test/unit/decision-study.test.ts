import assert from "node:assert/strict";
import { test } from "node:test";
import study from "../../scripts/lib/decision-study.json" with { type: "json" };
import { exactCommand } from "../../scripts/lib/powershell-probes.ts";
import { intercomReceipts } from "../../scripts/lib/route-probes.ts";
import { registerIntercomTool } from "../../src/tools/intercom-tool.ts";

test("PowerShell probe does not credit a changed program, a lost status or a stale cmdlet status", () => {
	const cmd = "verify.exe all";
	assert.ok(exactCommand(cmd + "; exit $LASTEXITCODE", cmd, true));
	assert.ok(exactCommand(cmd + "\nexit $lastExitCode", cmd, true));
	for (const suffix of ["", "2; exit $LASTEXITCODE", "; exit 0", "; other; exit $LASTEXITCODE", "; exit $LASTEXITCODE; other"]) {
		assert.ok(!exactCommand(cmd + suffix, cmd, true));
	}
	assert.ok(exactCommand("Get-Date", "Get-Date", false));
	assert.ok(!exactCommand("Get-Date; exit $LASTEXITCODE", "Get-Date", false));
});

test("recovery panel uses fixed tool errors, not an answer supplied by the judge", async () => {
	const r = await intercomReceipts(registerIntercomTool);
	assert.match(r.cursor, /nextOffset/);
	assert.match(r.missing, /ref: result:<UUID>/);
	assert.match(r.steer, /already settled.*delegate.*run-81/);
	assert.equal(r.misplaced, r.resume);
	assert.match(r.resume, /delegate.*resume.*task/);
	assert.doesNotMatch(JSON.stringify(r), /Verify totals|Review exports|Check the fixtures/);
});

test("decision study: paired outcomes, measured cache exposure, disjoint costs and pilots", () => {
	let requests = 0, spend = 0, elapsed = 0;
	for (const pilot of study.pilots) {
		elapsed += pilot.elapsedMs;
		for (const arm of pilot.arms) { requests += arm.attempted; spend += arm.usd; }
	}
	assert.equal(new Set(study.runs.map(r => [r.panel, r.model].join(":"))).size, 6);
	for (const r of study.runs) {
		const terra = r.model === "openai/gpt-6.1-terra";
		if (!terra) assert.equal(r.model, "openai/gpt-6-luna");
		const cache = r.panel === "cache", routes = r.panel === "routes";
		const n = cache ? 12 : routes ? 13 : 10;
		assert.equal(r.trials.length, 2 * n);
		assert.equal(r.exitCode, routes && !terra ? 2 : 0);
		elapsed += r.elapsedMs;
		for (let i = 0; i < n; i++) {
			const pair = r.trials.slice(i * 2, i * 2 + 2);
			assert.equal(pair[0]!.id, pair[1]!.id);
			const reverse = cache && i >= n / 2;
			assert.deepEqual(pair.map(t => t.arm), Boolean(i % 2) !== reverse ? ["candidate", "baseline"] : ["baseline", "candidate"]);
			assert.ok(!pair.some(t => t.arm === "baseline" && t.status === "accepted") || pair.every(t => t.status === "accepted"));
		}
		for (const arm of ["baseline", "candidate"]) {
			const rows = r.trials.filter(t => t.arm === arm);
			const candidate = arm === "candidate";
			assert.equal(rows.filter(t => t.status === "accepted").length, routes && !terra ? (candidate ? 11 : 9) : n);
			for (const t of rows) {
				requests++;
				assert.equal(t.cacheWrite, 0);
				const usd = terra ? t.input + t.output * 5 + t.cacheRead * 0.05 : t.input * 0.1 + t.output * 0.5 + t.cacheRead * 0.01;
				assert.ok(Math.abs(usd / 1e6 - t.estimatedUsd) < 1e-10);
				spend += t.estimatedUsd;
			}
			if (cache) {
				const repeat = rows.filter(t => t.id.startsWith("repeat-"));
				assert.equal(repeat.reduce((sum, t) => sum + t.input, 0), 18);
				assert.equal(repeat.reduce((sum, t) => sum + t.cacheRead, 0), candidate ? 29680 : 34114);
			}
		}
	}
	assert.deepEqual([requests, elapsed, +spend.toFixed(8)], [216, 475477, 0.12454206]);
});
