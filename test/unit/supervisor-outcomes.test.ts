import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { createReadTool } from "@earendil-works/pi-coding-agent";
import { outcomeCases, scoreOutcome } from "../../scripts/lib/supervisor-outcomes.ts";

const pass = { correct: true, evidence: true, format: true, accepted: true, wrongFields: [] };

test("seeded panels vary records independently of the preliminary note", () => {
	const stale = outcomeCases(1), matching = outcomeCases(3), other = outcomeCases(2);
	assert.deepEqual(outcomeCases(1), stale);
	assert.deepEqual(stale.map(fixture => fixture.id), ["independent", "serial"]);
	for (const [index, fixture] of stale.entries()) {
		const good = matching[index]!, alternate = other[index]!;
		assert.equal(fixture.prompt, good.prompt);
		assert.equal(fixture.prompt, alternate.prompt);
		const notes = Object.keys(fixture.files).filter(name => fixture.files[name] !== good.files[name]);
		assert.equal(notes.length, 1);
		assert.match(notes[0]!, /-note\.txt$/);
		assert.ok(fixture.required.some(name => name !== notes[0] && fixture.files[name] !== alternate.files[name]));
		assert.match(fixture.expected, /^summary=mismatch$/m);
		assert.match(good.expected, /^summary=match$/m);
		assert.equal(fixture.expected.replace("summary=mismatch", "summary=match"), good.expected);
		assert.equal(scoreOutcome(good, fixture.expected, good.required).correct, false);
		assert.equal(scoreOutcome(alternate, good.expected, alternate.required).correct, false);
	}
});

test("every named source is returned whole by a native read", async () => {
	const cwd = resolve("synthetic-workspace");
	for (const seed of [0, 1, 2, 3]) {
		for (const fixture of outcomeCases(seed)) {
			assert.deepEqual([...fixture.required].sort(), Object.keys(fixture.files).sort());
			for (const [name, source] of Object.entries(fixture.files)) {
				assert.match(name, /^[a-z][a-z-]*\.(txt|csv)$/);
				assert.ok(fixture.prompt.includes(name));
				const path = resolve(cwd, name);
				const read = createReadTool(cwd, { operations: {
					access: async file => { assert.equal(file, path); },
					readFile: async file => { assert.equal(file, path); return Buffer.from(source); },
				} });
				const result = await read.execute("outcome-read", { path: name });
				assert.deepEqual(result.content, [{ type: "text", text: source }], name);
			}
		}
	}
});

test("accepts equivalent structured artifacts without using participant or read order", () => {
	for (const seed of [0, 1, 2, 3]) {
		for (const fixture of outcomeCases(seed)) {
			assert.deepEqual(scoreOutcome(fixture, fixture.expected, fixture.required), pass);
			const values = fixture.expected.split("\n").filter(line => !line.startsWith("sources="));
			const sources = fixture.required.toReversed();
			const answer = ["```text", `sources = ${sources.join(", ")}`, ...values.reverse(), "```"].join("\r\n");
			assert.deepEqual(scoreOutcome(fixture, answer, [...sources, sources[0]!]), pass);
		}
	}
});

test("rejects swapped figures, plausible rule mistakes, and a copied stale note", () => {
	const [fund, pantry] = outcomeCases(1);
	assert.ok(fund && pantry);
	for (const [fixture, changes] of [
		[fund, [
			["tickets=167", "stalls=58", "gifts=62", "total=287", "summary=mismatch"],
			["tickets=58", "stalls=167"], // Same values and reconciled total, wrong categories.
			["stalls=56", "total=285"], // Waiver turns into a negative confirmed fee.
			["tickets=191", "total=311", "summary=match"], // Refunded tickets explain the stale note.
		]],
		[pantry, [
			["usable=92", "packed=13", "cleared=10", "total=60", "summary=mismatch"],
			["packed=10", "cleared=13"],
			["packed=15", "cleared=12", "total=72"], // Skipped approved pickups.
			["cleared=13", "total=78", "summary=match"], // Copied the pre-hold dispatch count.
		]],
	] as const) {
		const [gold, ...wrong] = changes;
		const answer = (fields: readonly string[]) => [...fields, `sources=${fixture.required.join(",")}`].join("\n");
		assert.deepEqual(scoreOutcome(fixture, answer(gold), fixture.required), pass);
		for (const patch of wrong) {
			const result = gold.map(line => patch.find(change => change.split("=")[0] === line.split("=")[0]) ?? line);
			assert.deepEqual(scoreOutcome(fixture, answer(result), fixture.required), {
				...pass, correct: false, accepted: false,
				wrongFields: gold.filter((line, i) => line !== result[i]).map(line => line.split("=")[0]),
			});
		}
	}
});

test("requires complete unambiguous fields, not numbers mentioned in prose", () => {
	for (const fixture of outcomeCases(1)) {
		const answer = fixture.expected;
		const total = /^total=\d+$/m.exec(answer)?.[0];
		assert.ok(total);
		for (const malformed of [
			`${total}\nsources=${fixture.required.join(",")}`,
			answer.slice(answer.indexOf("\n") + 1),
			answer.replace(total, `Quoted preliminary value: ${total}`),
			`${answer}\ntotal=999`,
			`${answer}\nCorrection: the actual dispatch total is 999.`,
		]) {
			const result = scoreOutcome(fixture, malformed, fixture.required);
			assert.equal(result.format, false, malformed);
			assert.equal(result.accepted, false, malformed);
		}
	}
});

test("citations must exactly cover the panel and have been observed", () => {
	for (const fixture of outcomeCases(1)) {
		const answer = fixture.expected;
		const [first, ...rest] = fixture.required;
		const cite = (files: readonly string[]) => answer.replace(/^sources=.*$/m, `sources=${files.join(",")}`);
		for (const [response, delivered] of [
			[answer, rest],
			[cite(rest), fixture.required],
			[cite([...rest, rest[0]!]), fixture.required],
			[cite([...fixture.required, "other.txt"]), [...fixture.required, "other.txt"]],
			[answer, [`nested/${first}`, ...rest]],
		] as const) {
			assert.deepEqual(scoreOutcome(fixture, response, delivered), { ...pass, evidence: false, accepted: false, wrongFields: ["sources"] });
		}
	}
});
