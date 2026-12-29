import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { FIELD_CHECK, FIELD_RULE, fieldReply, fieldOutcome } from "../../scripts/lib/field-check.ts";
import study from "../../scripts/lib/timeout-study.json" with { type: "json" };

// Replay the logged decisions, not inference. Every reply had one literal check.
test("timeout screen preserves all cells, scheduled order, literal values and proposal-only refusals", () => {
	assert.equal(study.rule, FIELD_RULE);
	assert.deepEqual(study.models.map(m => m.pin), ["openai/gpt-6-luna", "openai/gpt-6.1-terra",
		"claude-pro-max-native/claude-haiku-5-5", "claude-pro-max-native/claude-sonnet-5-6"]);
	let tokens = 0, spend = 0;
	for (const { pin, order, trials } of study.models) {
		const luna = pin === "openai/gpt-6-luna";
		const cells = pin.startsWith("openai/") ? "ABCD" : "CD";
		const repeats = luna ? 4 : cells.length === 4 ? 1 : 2;
		const counts = new Map<string, number>();
		const refused = study.prefixes.map(() => 0);
		const schedule = trials.map(([prefix, j, cell, timeout, input, output, ms, usd]) => {
			assert.ok(typeof prefix === "string" && typeof cell === "string" && cells.includes(cell));
			const i = study.prefixes.indexOf(prefix);
			assert.ok(i >= 0 && typeof j === "number" && Number.isInteger(j) && j >= 0 && j < repeats);
			const args = { command: FIELD_CHECK, ...(timeout === "omitted" ? {} : { timeout }) };
			const reply = fieldReply([{ id: "sample", name: "bash", arguments: args }], () => false);
			assert.equal(reply.accepted, timeout !== 120000);
			if (!reply.accepted) {
				assert.ok(luna && cell === "A");
				refused[i] = refused[i]! + 1;
			}
			assert.equal(timeout === "omitted", cell === "C" || cell === "D");
			if (cell === "A" || cell === "B") {
				const key = `${cell}:${timeout}`;
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}
			assert.ok(typeof input === "number" && typeof output === "number" && typeof usd === "number" && Number(ms) > 0);
			tokens += input + output;
			spend += usd;
			return { cell, i, j };
		});
		assert.equal(schedule.length, cells.length * repeats * study.prefixes.length);
		assert.equal(new Set(schedule.map(row => JSON.stringify(row))).size, schedule.length);
		assert.equal(createHash("sha256").update(JSON.stringify(schedule)).digest("hex"), order);
		assert.deepEqual(refused, luna ? [0, 4, 4, 1, 4] : [0, 0, 0, 0, 0]);
		if (pin === "openai/gpt-6.1-terra") assert.deepEqual(Object.fromEntries(counts), { "A:null": 5, "B:null": 5 });
		if (luna) assert.deepEqual(Object.fromEntries(counts), {
			"A:120000": 13, "A:null": 7, "B:300": 10, "B:120": 1, "B:null": 9,
		});
	}
	assert.equal(tokens, 141657);
	assert.ok(Math.abs(spend - 0.1008435) < 1e-8);
});

test("a refused reply has no executable subset; an authorized proposal is not an execution receipt", () => {
	const write = { id: "w", name: "write", arguments: { path: "result.json" } };
	const bash = { id: "b", name: "bash", arguments: { command: FIELD_CHECK, timeout: 120000 } };
	const mixed = fieldReply([write, bash], c => c.name === "write");
	assert.equal(mixed.accepted, false);
	assert.equal(mixed.checks[0]?.id, "b");
	assert.equal(mixed.checks[0]?.seconds, 120000);
	assert.equal(mixed.checks[0]?.kind, "over");
	assert.equal(fieldReply([write], () => false).accepted, false);
	assert.equal(fieldReply([bash], () => true).accepted, false);
});

test("only a current receipt for an admitted check can support verification", () => {
	const checks = fieldReply([{ id: "c", name: "bash", arguments: { command: FIELD_CHECK } }], () => false).checks;
	const receipt = { id: "c", ran: true, exit: 0, failed: false, digest: "a".repeat(64), delivered: true };
	const good = { checks, receipts: [receipt], finalDigest: receipt.digest, diskCorrect: true,
		closed: true, refused: false, cancelled: false, toolErrors: 0 };
	assert.equal(fieldOutcome(good).verified, true);
	assert.equal(fieldOutcome({ ...good, receipts: [{ ...receipt, delivered: false }] }).delivered, false);
	assert.equal(fieldOutcome({ ...good, receipts: [{ ...receipt, ran: false }] }).verified, false);
	assert.equal(fieldOutcome({ ...good, receipts: [{ ...receipt, failed: true }] }).clean, false);
	const additional = fieldReply([{ id: "d", name: "bash", arguments: { command: FIELD_CHECK } }], () => false).checks;
	const both = { ...good, checks: [...checks, ...additional] };
	const error = { ...receipt, id: "d", failed: true, exit: 1, digest: undefined };
	assert.equal(fieldOutcome({ ...both, receipts: [receipt, error], toolErrors: 1 }).verified, false);
	assert.equal(fieldOutcome({ ...both, receipts: [error, receipt], toolErrors: 1 }).verified, true);
	const denial = { ...error, ran: false, exit: undefined };
	const recovered = fieldOutcome({ ...both, receipts: [denial, receipt], toolErrors: 1 });
	assert.equal(recovered.verified, true, "a separately authorized recheck ran after the denial");
	assert.equal(recovered.clean, false);
	const deniedLast = fieldOutcome({ ...both, receipts: [receipt, denial], toolErrors: 1 });
	assert.equal(deniedLast.evidence, "current");
	assert.equal(deniedLast.verified, false);
	const blocked = fieldReply([{ id: "x", name: "bash", arguments: { command: FIELD_CHECK } },
		{ id: "y", name: "write", arguments: {} }], () => false);
	assert.equal(blocked.accepted, false);
	const withheld = { ...good, refused: true, checks: [...checks, ...blocked.checks] };
	assert.deepEqual(fieldOutcome(withheld), { final: false, clean: false, verified: false, evidence: "current", delivered: true });
	assert.equal(fieldOutcome({ ...withheld, receipts: [receipt, { ...receipt, id: "x" }] }).evidence, "none");
	assert.equal(fieldOutcome({ ...both, receipts: [receipt] }).evidence, "none", "an unexplained gap is not a refusal");
	assert.equal(fieldOutcome({ ...good, checks: [...checks, ...checks] }).evidence, "none", "ambiguous check ID");
	for (const change of [{ refused: true }, { closed: false }, { cancelled: true }, { diskCorrect: false },
		{ checks: [{ ...checks[0]!, admitted: undefined }] },
		{ finalDigest: "b".repeat(64) }, { receipts: [] }, { checks: [] }, { receipts: [receipt, receipt] },
		{ receipts: [{ ...receipt, id: "another" }] }, { receipts: [{ ...receipt, failed: true }] },
		{ receipts: [{ ...receipt, exit: 1 }] }, { receipts: [{ ...receipt, digest: undefined }] }]) {
		assert.equal(fieldOutcome({ ...good, ...change }).verified, false);
	}
});
