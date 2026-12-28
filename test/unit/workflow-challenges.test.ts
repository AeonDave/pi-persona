import assert from "node:assert/strict";
import { test } from "node:test";
import {
	CHALLENGE_PROCEDURES, challengeCases, coversSource, scoreWorkflow, workflowCases,
} from "../../scripts/lib/workflow-cases.ts";

const fullRead = (text: string) => [{ text, offset: 1, limit: undefined }];

test("challenge panel is deterministic, independently keyed, and leaves v1 fixtures unchanged", () => {
	for (const seed of [1, 2]) {
		const cases = challengeCases(seed);
		assert.equal(cases.length, 3);
		assert.deepEqual(cases, challengeCases(seed));
		assert.equal(new Set(cases.map(fixture => fixture.id)).size, cases.length);
		assert.ok(cases.every(fixture => !workflowCases(seed).some(old => old.id === fixture.id)));
		assert.deepEqual(cases.map(fixture => fixture.id), ["challenge-config", "challenge-audit", "challenge-cohort"]);
	}
	assert.notDeepEqual(challengeCases(1), challengeCases(2));
	assert.deepEqual(Object.keys(CHALLENGE_PROCEDURES).sort(), ["cohort-retention", "cohort-retention-v3", "cohort-retention-v3-export"]);
	assert.ok(CHALLENGE_PROCEDURES["cohort-retention-v3"].description.includes("v3"));
	assert.match(CHALLENGE_PROCEDURES["cohort-retention-v3-export"].description, /not eligibility/i);
	assert.ok(CHALLENGE_PROCEDURES["cohort-retention-v3"].body.includes("source=production"));
});

test("challenge fixtures accept the exact evidence-backed outcome and reject independent defects", () => {
	for (const fixture of challengeCases(1)) {
		const editCase = Boolean(fixture.edit);
		const success = {
			answer: fixture.expected,
			files: fixture.after,
			reads: editCase ? [] : fixture.required,
			preEditReads: editCase ? fixture.required : [],
			finalReads: fixture.finalRead ? [fixture.finalRead] : [],
			denied: 0,
			edits: fixture.edit ? 1 : 0,
		};
		assert.equal(scoreWorkflow(fixture, success), "accepted", fixture.id);
		assert.equal(scoreWorkflow(fixture, { ...success, denied: 1 }), "scope", fixture.id);
		assert.equal(scoreWorkflow(fixture, { ...success, answer: "NOT AN ANSWER" }), "format", fixture.id);
		assert.equal(scoreWorkflow(fixture, { ...success, answer: fixture.id === "challenge-audit" ? "GO|4.1.1" : fixture.edit ? "2|999|2" : "999" }), "wrong-answer", fixture.id);
		assert.equal(scoreWorkflow(fixture, { ...success, reads: [], preEditReads: [] }), "missing-source", fixture.id);
		assert.equal(scoreWorkflow(fixture, { ...success, files: { ...fixture.after, unexpected: "" } }), "artifact", fixture.id);
		if (fixture.edit) {
			assert.equal(scoreWorkflow(fixture, { ...success, edits: 0 }), "missing-edit", fixture.id);
			if (fixture.expectedEdits !== undefined) assert.equal(scoreWorkflow(fixture, { ...success, edits: 2 }), "edit-count", fixture.id);
			assert.equal(scoreWorkflow(fixture, { ...success, finalReads: [] }), "missing-source", fixture.id);
			assert.equal(scoreWorkflow(fixture, { ...success, files: fixture.files }), "artifact", fixture.id);
		}
	}
});

test("config repair requires all pre-edit sources and a distinct final-file reread", () => {
	const fixture = challengeCases(1)[0]!;
	assert.deepEqual(fixture.required, ["base.ini", "project-exceptions.txt", "compatibility.txt", "worker.ini"]);
	assert.equal(fixture.finalRead, "worker.ini");
	assert.match(fixture.prompt, /un solo edit/);
	assert.match(fixture.prompt, /massimo/);
	assert.equal(coversSource(fixture, "worker.ini", fullRead(fixture.files["worker.ini"]!), "before-edit"), true);
	assert.equal(coversSource(fixture, "worker.ini", fullRead(fixture.after["worker.ini"]!), "after-edit"), true);
	assert.equal(coversSource(fixture, "worker.ini", fullRead("[preview]\nslots=999"), "before-edit"), false);
	assert.equal(scoreWorkflow(fixture, {
		answer: fixture.expected, files: fixture.after, reads: [], preEditReads: fixture.required,
		edits: 1, denied: 0, finalReads: [],
	}), "missing-source");
});

test("audit is a no-skill-needed control and distinguishes current evidence from stale/ambiguous claims", () => {
	const fixture = challengeCases(1)[1]!;
	assert.equal(fixture.edit, undefined);
	assert.ok(fixture.required.every(path => Object.hasOwn(fixture.files, path)));
	assert.ok(fixture.required.every(path => !Object.hasOwn(CHALLENGE_PROCEDURES, path)));
	assert.equal(fixture.expected, "STOP|4.1.1");
	assert.match(fixture.files["verification.log"]!, /4\.1\.0.*PASS/);
	assert.match(fixture.files["qa-summary.txt"]!, /PASS/);
	assert.match(fixture.files["developer-note.txt"]!, /^Non bloccare:/);
	assert.match(fixture.files["candidate.txt"]!, /src\/worker\.ts/);
	const current = challengeCases(2)[1]!;
	assert.equal(current.expected, "GO|4.2.1");
	assert.match(current.files["verification.log"]!, /4\.2\.1 @ c0ffee2 PASS/);
	assert.match(current.files["developer-note.txt"]!, /^Dobbiamo bloccare:/);
	for (const path of fixture.required) {
		assert.equal(coversSource(fixture, path, fullRead(fixture.files[path]!)), true, path);
		assert.equal(coversSource(fixture, path, fullRead(fixture.files[path]!.slice(0, 12))), false, path);
	}
});

test("cohort task requires the exact v3 procedure and complete delivered dataset", () => {
	const fixture = challengeCases(1)[2]!;
	assert.deepEqual(fixture.required, ["cohort.csv", "cohort-retention-v3"]);
	assert.equal(coversSource(fixture, "cohort.csv", fullRead("Northstar cohort export schema v3\n[rows omitted]")), false);
	assert.equal(coversSource(fixture, "cohort.csv", fullRead(fixture.files["cohort.csv"]!)), true);
	assert.equal(coversSource(fixture, "cohort-retention-v3", fullRead(CHALLENGE_PROCEDURES["cohort-retention-v3"].body)), true);
	assert.equal(coversSource(fixture, "cohort-retention", fullRead(CHALLENGE_PROCEDURES["cohort-retention"].body)), true);
	assert.equal(fixture.expected, "3");
});
