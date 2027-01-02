import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import study from "../../scripts/lib/sweep-study.json" with { type: "json" };

// Recompute the published figures from the recorded sessions. No inference and no scoring of raw answers.
const report = readFileSync(new URL("../../docs/BENCHMARK.md", import.meta.url), "utf8");

/** Two-sided exact sign test; ties are left out by the caller. */
function signTest(wins: number, losses: number): number {
	const n = wins + losses;
	let tail = 0, ways = 1;
	for (let k = 0; k <= Math.min(wins, losses); k++) {
		tail += ways / 2 ** n;
		ways = ways * (n - k) / (k + 1);
	}
	return Math.min(1, 2 * tail);
}

const sessions = study.confirmation.map(([seed, arm, right, first, messages, seconds, usd]) => ({
	seed: Number(seed), arm: String(arm), right: Number(right), first: Number(first), messages: Number(messages), seconds: Number(seconds), usd: Number(usd),
}));
const of = (arm: string) => sessions.filter((s) => s.arm === arm).sort((a, b) => a.seed - b.seed);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

test("the long-reading confirmation keeps every planned session and reproduces the published table", () => {
	const seeds = Array.from({ length: 16 }, (_, i) => 11 + i);
	for (const arm of ["dev", "firm", "sub"]) assert.deepEqual(of(arm).map((s) => s.seed), seeds, arm);
	assert.equal(sessions.length, 48);
	const row = (label: string, cell: (arm: string) => string) => {
		const cells = ["dev", "firm", "sub"].map(cell);
		const line = report.split("\n").find((text) => text.startsWith(`| ${label}`));
		assert.ok(line, label);
		assert.deepEqual(line.replaceAll("*", "").split("|").slice(2, 5).map((text) => text.trim()), cells, label);
	};
	const finished = (arm: string) => of(arm).filter((s) => s.right >= study.finishedFrom).length;
	row("Finished (", (arm) => String(finished(arm)));
	row("Finished in the first answer", (arm) => String(of(arm).filter((s) => s.first >= study.finishedFrom).length));
	row("Agreements right", (arm) => sum(of(arm).map((s) => s.right)).toLocaleString("en-US"));
	row("\"Continue\" messages", (arm) => String(sum(of(arm).map((s) => s.messages))));
	row("Catalog USD, total", (arm) => sum(of(arm).map((s) => s.usd)).toFixed(2));
	row("Catalog USD per finished session", (arm) => (sum(of(arm).map((s) => s.usd)) / finished(arm)).toFixed(3));
	row("Mean session time", (arm) => `${Math.round(sum(of(arm).map((s) => s.seconds)) / 16)} s`);
});

test("the long-reading comparisons reproduce the published sign tests", () => {
	const pairs = (a: string, b: string, better: (x: typeof sessions[number], y: typeof sessions[number]) => boolean) => {
		const left = of(a), right = of(b);
		return [left.filter((x, i) => better(x, right[i]!)).length, right.filter((y, i) => better(y, left[i]!)).length] as const;
	};
	const finishes = pairs("dev", "firm", (x, y) => x.right >= study.finishedFrom && y.right < study.finishedFrom);
	assert.equal(signTest(...finishes).toFixed(3), "0.016");
	assert.deepEqual(finishes, [7, 0]);
	assert.deepEqual(pairs("dev", "sub", (x, y) => x.right >= study.finishedFrom && y.right < study.finishedFrom), [0, 0]);
	const cost = pairs("dev", "sub", (x, y) => x.usd < y.usd);
	assert.equal(signTest(...cost).toFixed(3), "0.021");
	assert.deepEqual(cost, [13, 3]);
	const time = pairs("dev", "sub", (x, y) => x.seconds < y.seconds);
	assert.equal(signTest(...time).toFixed(2), "0.80");
	assert.deepEqual(time, [9, 7]);
});

test("the rejected launch wording keeps its losses, including sessions the bench stopped", () => {
	const rows = study.launch.map(([model, name, wording, good, , , stopped]) => ({ model: String(model), name: String(name), wording: String(wording), good: good === true, stopped: stopped === true }));
	assert.equal(new Set(rows.map((r) => `${r.model} ${r.name} ${r.wording}`)).size, 120);
	const good = (kind: string, wording: string) => ["terra", "luna", "glm", "flash"]
		.map((model) => rows.filter((r) => r.model === model && r.name.startsWith(kind) && r.wording === wording && r.good).length);
	assert.deepEqual(good("read", "old"), [10, 2, 7, 3]);
	assert.deepEqual(good("read", "new"), [7, 7, 3, 5]);
	assert.deepEqual([sum(good("shell", "old")), sum(good("shell", "new"))], [17, 14]);
	const wins = (better: string, worse: string) => rows.filter((r) => r.name.startsWith("read") && r.wording === better && r.good
		&& !rows.find((o) => o.model === r.model && o.name === r.name && o.wording === worse)!.good).length;
	assert.deepEqual([wins("new", "old"), wins("old", "new")], [10, 10]);
	assert.equal(rows.filter((r) => r.stopped).length, 6);
	assert.ok(rows.every((r) => !(r.stopped && r.good)));
});
