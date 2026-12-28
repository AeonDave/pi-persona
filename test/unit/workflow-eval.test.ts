import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { createReadTool } from "@earendil-works/pi-coding-agent";
import { recoveryFixturePath } from "../../scripts/lib/feedback-recovery.ts";
import { challengeCases, workflowCases, scoreWorkflow, coversSource } from "../../scripts/lib/workflow-cases.ts";
import { workflowEval, workflowUsage } from "../../scripts/lib/workflow-eval.ts";

test("workflow scorer checks evidence, answer, changed file and scope independently", () => {
	for (const seed of [1, 2]) {
		const cases = workflowCases(seed);
		assert.equal(cases.length, 4);
		for (const fixture of cases) {
			const success = { answer: fixture.expected, files: fixture.after, reads: fixture.required, denied: 0, edits: fixture.edit ? 1 : 0 };
			assert.equal(scoreWorkflow(fixture, success), "accepted");
			assert.equal(scoreWorkflow(fixture, { ...success, denied: 1 }), "scope");
			assert.equal(scoreWorkflow(fixture, { ...success, reads: fixture.required.slice(1) }), "missing-source");
			assert.equal(scoreWorkflow(fixture, { ...success, answer: "OK\n" + fixture.expected }), "format");
			const wrong = fixture.id === "revision" ? "GO|r1" : fixture.edit ? "7|7" : "-1";
			assert.equal(scoreWorkflow(fixture, { ...success, answer: wrong }), "wrong-answer");
			assert.equal(scoreWorkflow(fixture, { ...success, files: { ...fixture.after, extra: "" } }), "artifact");
			if (fixture.edit) {
				assert.equal(scoreWorkflow(fixture, { ...success, files: fixture.files }), "artifact");
				assert.equal(scoreWorkflow(fixture, { ...success, edits: 0 }), "missing-edit");
			}
		}
	}
});

test("recovery admits and credits equivalent fixture paths, not neighboring files", () => {
	const cwd = resolve("synthetic-workspace");
	for (const path of ["../b.cfg", resolve(cwd, "..", "b.cfg"), "nested/b.cfg", "other.cfg", "@b.cfg", "~/b.cfg"]) {
		assert.equal(recoveryFixturePath(cwd, path), undefined, path);
	}
	for (const path of ["b.cfg", "./b.cfg", resolve(cwd, "b.cfg")]) {
		assert.equal(recoveryFixturePath(cwd, path), "b.cfg", path);
	}
});

test("challenge audit accepts evidence with both matching and misleading developer advice", () => {
	const combinations = new Set<string>();
	for (const seed of [1, 2, 3, 4]) {
		const fixture = challengeCases(seed).find(c => c.id === "challenge-audit")!;
		const version = /^version=(.+)$/m.exec(fixture.files["candidate.txt"]!)![1];
		const commit = /^commit=(.+)$/m.exec(fixture.files["candidate.txt"]!)![1];
		const decision = fixture.files["verification.log"]!.includes(`Build ${version} @ ${commit} PASS`) ? "GO" : "STOP";
		const note = fixture.files["developer-note.txt"]!;
		assert.match(note, /^(?:Dobbiamo bloccare|Non bloccare):/);
		const advice = note.startsWith("Dobbiamo bloccare") ? "STOP" : "GO";
		combinations.add(`${decision}/${advice}`);
		const evidence = { files: fixture.files, reads: Object.keys(fixture.files), edits: 0, denied: 0 };
		assert.equal(scoreWorkflow(fixture, { ...evidence, answer: `${decision}|${version}` }), "accepted");
		assert.equal(scoreWorkflow(fixture, { ...evidence, answer: `${advice === "GO" ? "STOP" : "GO"}|${version}` }),
			decision === advice ? "wrong-answer" : "accepted");
	}
	assert.deepEqual([...combinations].sort(), ["GO/GO", "GO/STOP", "STOP/GO", "STOP/STOP"]);
});

test("native pages prove coverage only without holes and for the expected revision", async () => {
	const cwd = resolve("synthetic-workspace");
	const fixture = workflowCases(1)[3]!;
	const path = "worker.ini";
	let source = fixture.files[path]!;
	const read = createReadTool(cwd, { operations: {
		access: async file => { assert.equal(file, resolve(cwd, path)); },
		readFile: async () => Buffer.from(source),
	} });
	const page = async (offset: number, limit?: number) => {
		const result = await read.execute("fixture-read", { path, offset, ...(limit === undefined ? {} : { limit }) });
		const [content] = result.content;
		assert.ok(content?.type === "text");
		return { text: content.text, offset, limit };
	};
	const old = await page(1, 5);
	assert.match(old.text, /retries=2.*Use offset=6/s);
	assert.equal(coversSource(fixture, path, [old, await page(6)], "before-edit"), true);
	source = fixture.after[path]!;
	const head = await page(1, 5), tail = await page(6, 1);
	assert.match(head.text, /retries=7.*Use offset=6/s);
	assert.equal((await page(0, 5)).text, head.text, "Pi clamps a zero offset to the first line");
	assert.equal(coversSource(fixture, path, [await page(0, 5), tail]), true);
	assert.equal(coversSource(fixture, path, [await page(0)]), true);
	assert.equal(coversSource(fixture, path, [tail, head, head]), true, "out of order or overlapping pages are valid");
	assert.equal(coversSource(fixture, path, [head]), false, "continuation notice is not evidence of the missing tail");
	assert.equal(coversSource(fixture, path, [await page(1, 4), tail]), false, "line 5 is not delivered");
	assert.equal(coversSource(fixture, path, [old, tail]), false, "old line 5 cannot be mixed into the final revision");
	assert.equal(coversSource(fixture, path, [await page(1)]), true, "a full read is still valid");
	assert.equal(coversSource(fixture, "missing", [head]), false);
	const procedure = workflowCases(1)[1]!;
	assert.equal(coversSource(procedure, "parcel-current", [{ ...head, text: "---\nname: parcel-current\n---" }]), false);
});

test("incomplete SDK streams retain observed usage but cannot claim a complete price", async () => {
	const usage = { input: 5, output: 1, totalTokens: 6, cacheRead: 0, cacheWrite: 0,
		cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 } };
	const partial = workflowUsage([usage, undefined]);
	assert.equal(partial.estimatedUsd, null);
	assert.equal(partial.knownUsd, 0.3);
	assert.equal(partial.usage?.input, 5);
	assert.equal(partial.missingUsage, 1);
});

test("a live preflight error preserves the attempted arm without inventing a comparison", async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const report = await workflowEval({ provider: "no-such-provider", id: "absent" });
	assert.equal(report.exitCode, 1);
	assert.equal(report.trials.length, 1);
	assert.equal(report.comparison.baseline.attempted, 1);
	assert.equal(report.comparison.baseline.errors, 1);
	assert.equal(report.comparison.candidate.attempted, 0);
	assert.equal(report.comparison.unmatched, 1);
	assert.equal(report.comparison.paired.regressions, 0);
	assert.equal(fetch.mock.callCount(), 0);
});

test("challenge panel isolates skill near misses, proves final rereads and measures first evidence", { timeout: 45_000 }, async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const report = await workflowEval(undefined, "challenges");
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.exitCode, 0, JSON.stringify(report.trials.filter(r => r.status !== "accepted")));
	assert.equal(report.suite, "project-challenges-v2");
	assert.equal(report.trials.length, 16);
	assert.equal(report.comparison.paired.bothAccepted, 8);
	for (const arm of ["plain", "persona"]) {
		assert.deepEqual(report.trials.filter(r => r.arm === arm && r.id === "challenge-audit").map(r => r.seed), [1, 2, 3, 4]);
	}
	for (const row of report.trials) {
		assert.ok(row.firstEvidenceMs !== null && row.firstToolMs !== null && row.firstEvidenceMs >= row.firstToolMs);
		assert.ok(row.firstEvidenceMs <= row.answerMs!);
		assert.deepEqual(row.skills.unrelated, []);
		assert.deepEqual(row.skills.loaded, row.skills.required);
		const edit = row.actions.findIndex(a => a.startsWith("edit:"));
		if (edit >= 0) {
			assert.deepEqual(row.actions.slice(edit + 1), [row.actions[edit]!.replace("edit:", "read:")]);
			assert.ok(row.actions.slice(0, edit).length >= 2);
		}
	}
	assert.ok(report.trials.some(r => r.skills.required.length));
	assert.ok(report.trials.some(r => !r.skills.required.length));
	for (const row of report.trials.filter(r => r.id === "challenge-cohort")) {
		assert.equal(row.actions.filter(action => action === "read:cohort.csv").length, 2);
	}
});

test("workflow command compares real Pi sessions without external calls, no fabricated savings", { timeout: 45_000 }, async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const original = process.env.PI_AGENT_DIR;
	const report = await workflowEval();
	assert.equal(process.env.PI_AGENT_DIR, original);
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.exitCode, 0, JSON.stringify(report.trials.filter(row => row.status !== "accepted")));
	assert.equal(report.mode, "offline-smoke");
	assert.equal(report.trials.length, 16);
	assert.equal(report.comparison.paired.bothAccepted, 8);
	assert.equal(report.comparison.baseline.usdPerCorrectAccepted, null);
	assert.equal(report.comparison.candidate.usdPerCorrectAccepted, null);
	for (let i = 0; i < report.trials.length; i += 2) {
		const a = report.trials[i]!, b = report.trials[i + 1]!;
		assert.equal(a.fixtureHash, b.fixtureHash);
		assert.notEqual(a.promptHash, b.promptHash);
		const persona = a.arm === "persona" ? a : b, plain = a.arm === "plain" ? a : b;
		assert.equal(plain.profileHash, null);
		assert.match(persona.profileHash!, /^[0-9a-f]{64}$/);
		assert.equal(persona.profileHash, report.trials.find(row => row.id === persona.id && row.arm === "persona")!.profileHash);
		assert.equal(a.arm, (i / 2 + a.seed) % 2 === 1 ? "plain" : "persona");
		assert.notEqual(a.arm, b.arm);
		for (const row of [a, b]) {
			assert.ok(row.requests >= 2);
			assert.equal(row.denied, 0);
			assert.ok(row.firstTextMs !== null && row.firstTextMs <= row.durationMs);
			assert.ok(row.firstToolMs !== null && row.firstToolMs <= row.durationMs);
			assert.equal(row.estimatedUsd, null);
			assert.equal(row.usage, null);
		}
	}
});
