// A contract definition is admitted before it can instruct, pin or validate a run.
// Reply extraction and value validation are in contract.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";

import { type ContractDef, contractInstructions, DEFAULT_CONTRACT, installedContractNames, parseAndValidate, parseContract, pinContract } from "../../../src/core/contract.ts";

/** Fail with the full text when an exact instruction line is absent. */
function assertLines(text: string, expected: string[]): void {
	const lines = text.split("\n");
	for (const line of expected) assert.ok(lines.includes(line), `missing line ${JSON.stringify(line)} in:\n${text}`);
}

test("parseContract admits a contract file unchanged and the result validates replies", () => {
	const file = {
		name: "review-verdict",
		fields: {
			vote: { type: "string", required: true },
			confidence: { type: "number", min: 0, max: 1 },
			stance: { type: "enum", values: ["approve", "reject"] },
			proof: { type: "string", minLength: 12 },
		},
	};
	const parsed = parseContract(JSON.stringify(file));
	assert.deepEqual(parsed, { ok: true, def: file });
	if (!parsed.ok) return;
	assert.deepEqual(parseAndValidate('{"vote":"approve","stance":"approve"}', parsed.def), { ok: true, value: { vote: "approve", stance: "approve" } });
});

test("parseContract rejects malformed files and names the exact cause and path", () => {
	const nested = (broken: unknown) => JSON.stringify({ name: "bad", fields: { nested: { type: "object", fields: { broken } } } });
	const cases: Array<{ name: string; content: string; error: string }> = [
		{ name: "not JSON", content: "not json", error: "contract is not valid JSON" },
		{ name: "not an object", content: "[]", error: "contract must be a JSON object" },
		{ name: "missing name", content: JSON.stringify({ fields: {} }), error: "contract.name must be a non-empty string of at most 128 characters" },
		{ name: "blank name", content: JSON.stringify({ name: "  ", fields: {} }), error: "contract.name must be a non-empty string of at most 128 characters" },
		{ name: "unsupported top-level property", content: JSON.stringify({ name: "x", fields: {}, version: 1 }), error: "contract.version is not a supported property" },
		{ name: "empty field name", content: JSON.stringify({ name: "x", fields: { "": { type: "string" } } }), error: '"" must have a name of 1..128 characters' },
		{ name: "missing fields", content: JSON.stringify({ name: "x" }), error: "contract.fields must be an object" },
		{ name: "unknown type", content: JSON.stringify({ name: "x", fields: { a: { type: "wat" } } }), error: "field a has an invalid type (string|number|integer|boolean|enum|object|array)" },
		{ name: "enum without values", content: JSON.stringify({ name: "x", fields: { a: { type: "enum" } } }), error: "enum field a needs 1..128 string values" },
		// A malformed or misplaced constraint deep in the tree must report its full path.
		{ name: "array without items", content: nested({ type: "array" }), error: "field nested.broken[] must be an object" },
		{ name: "object without fields", content: nested({ type: "object" }), error: "nested.broken.fields must be an object" },
		{ name: "non-boolean required", content: nested({ type: "string", required: "yes" }), error: "field nested.broken.required must be a boolean" },
		{ name: "string bound", content: nested({ type: "number", min: "1" }), error: "field nested.broken.min must be a number" },
		{ name: "min above max", content: nested({ type: "number", min: 3, max: 2 }), error: "field nested.broken.min must not exceed max" },
		{ name: "negative minLength", content: nested({ type: "string", minLength: -1 }), error: "field nested.broken.minLength must be a non-negative integer" },
		{ name: "fractional minLength", content: nested({ type: "string", minLength: 1.5 }), error: "field nested.broken.minLength must be a non-negative integer" },
		{ name: "empty enum", content: nested({ type: "enum", values: [] }), error: "enum field nested.broken needs 1..128 string values" },
		{ name: "non-string enum value", content: nested({ type: "enum", values: ["x", 2] }), error: "enum field nested.broken needs 1..128 string values" },
		{ name: "bound on a boolean", content: nested({ type: "boolean", min: 0 }), error: "field nested.broken.min is not supported for boolean" },
		{ name: "fields on a string", content: nested({ type: "string", fields: {} }), error: "field nested.broken.fields is not supported for string" },
		{ name: "maxItems over the item limit", content: nested({ type: "array", items: { type: "string" }, maxItems: 1025 }), error: "field nested.broken.maxItems cannot exceed 1024" },
		{ name: "minItems over the item limit", content: nested({ type: "array", items: { type: "string" }, minItems: 1025 }), error: "field nested.broken.minItems cannot exceed 1024" },
		{ name: "minItems above maxItems", content: nested({ type: "array", items: { type: "string" }, minItems: 2, maxItems: 1 }), error: "field nested.broken.minItems must not exceed maxItems" },
		{ name: "fractional minItems", content: nested({ type: "array", items: { type: "string" }, minItems: 0.5 }), error: "field nested.broken.minItems must be a non-negative integer" },
		{ name: "unknown item type", content: nested({ type: "array", items: { type: "wrong" } }), error: "field nested.broken[] has an invalid type (string|number|integer|boolean|enum|object|array)" },
		{ name: "unknown property", content: nested({ type: "string", typo: true }), error: "field nested.broken.typo is not supported for string" },
		// JSON.parse turns "__proto__" into an own key; a field name must never reach an object prototype.
		...["__proto__", "constructor", "prototype"].map((key) => ({ name: `${key} field name`, content: `{"name":"bad","fields":{"${key}":{"type":"string"}}}`, error: `fields.${key} is a forbidden key` })),
	];
	for (const { name, content, error } of cases) assert.deepEqual(parseContract(content), { ok: false, error }, name);
});

test("schema recursion, field count and enum size have hard bounds", () => {
	const arrays = (depth: number) => {
		let field: unknown = { type: "string" };
		for (let i = 0; i < depth; i++) field = { type: "array", items: field };
		return field;
	};
	const strings = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${i}`, { type: "string" }]));
	const choices = (count: number) => ({ choice: { type: "enum", values: Array.from({ length: count }, (_, i) => `${i}`) } });
	const objects = (depth: number): unknown => (depth === 0 ? { type: "string" } : { type: "object", fields: { o: objects(depth - 1) } });
	// Each limit is checked on both sides, so an off-by-one in either direction shows.
	const cases: Array<{ name: string; fields: unknown; error?: string }> = [
		{ name: "depth 8", fields: { deep: arrays(7) } },
		{ name: "depth 9", fields: { deep: arrays(8) }, error: "deep[][][][][][][][] exceeds maximum schema depth 8" },
		{ name: "depth 11", fields: { deep: arrays(10) }, error: "deep[][][][][][][][] exceeds maximum schema depth 8" },
		{ name: "256 fields", fields: strings(256) },
		{ name: "257 fields", fields: strings(257), error: "contract exceeds 256 fields and item schemas" },
		{ name: "128 enum values", fields: choices(128) },
		{ name: "129 enum values", fields: choices(129), error: "enum field choice needs 1..128 string values" },
		{ name: "objects 8 deep", fields: { o: objects(7) } },
		{ name: "objects 9 deep", fields: { o: objects(8) }, error: "o.o.o.o.o.o.o.o.o exceeds maximum schema depth 8" },
		// Data admission (JSON depth 27) takes over from the schema-depth check once a chain
		// is deep enough: 13 levels still reach the schema check, 14 do not.
		{ name: "objects 13 deep", fields: { o: objects(12) }, error: "o.o.o.o.o.o.o.o.o exceeds maximum schema depth 8" },
		{ name: "objects 14 deep", fields: { o: objects(13) }, error: `${Array(14).fill("fields.o").join(".")} exceeds maximum depth 27` },
		{ name: "128-character field name", fields: { ["f".repeat(128)]: { type: "string" } } },
		{ name: "129-character field name", fields: { ["f".repeat(129)]: { type: "string" } }, error: `${"f".repeat(64)}... must have a name of 1..128 characters` },
		// Zero, equal and negative bounds, a single enum value and maxItems at the item limit are all valid.
		{ name: "bounds at their edges", fields: {
			text: { type: "string", minLength: 0 },
			list: { type: "array", items: { type: "string" }, minItems: 0, maxItems: 1024 },
			pair: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2 },
			exact: { type: "integer", min: 3, max: 3 },
			negative: { type: "number", min: -2.5, max: -0.5 },
			only: { type: "enum", values: ["one"] },
		} },
	];
	for (const { name, fields, error } of cases) {
		const contract = { name: "bounded", fields };
		assert.deepEqual(parseContract(JSON.stringify(contract)), error ? { ok: false, error } : { ok: true, def: contract }, name);
	}
	for (const [name, error] of [["n".repeat(128), undefined], ["n".repeat(129), "contract.name must be a non-empty string of at most 128 characters"]] as const) {
		const contract = { name, fields: {} };
		assert.deepEqual(parseContract(JSON.stringify(contract)), error ? { ok: false, error } : { ok: true, def: contract }, `${name.length}-character contract name`);
	}
	// The file limit counts the file's own characters, whitespace included.
	const sized = { name: "sized", fields: {} };
	assert.deepEqual(parseContract(JSON.stringify(sized).padEnd(65_536)), { ok: true, def: sized }, "file of 65,536 characters");
	assert.deepEqual(parseContract(JSON.stringify(sized).padEnd(65_537)), { ok: false, error: "contract exceeds 65536 characters" }, "file of 65,537 characters");
});

test("a programmatic definition JSON cannot express is refused at every entry point without running its accessors", () => {
	const cyclic: ContractDef = { name: "loop", fields: { result: { type: "string" } } };
	cyclic.fields.loop = { type: "object", fields: cyclic.fields };
	let getterCalls = 0;
	const accessorName = Object.defineProperty({ fields: {} }, "name", { enumerable: true, get() { getterCalls++; throw new Error("must not run"); } }) as ContractDef;
	const cases: Array<{ name: string; def: ContractDef; error: string }> = [
		// Data admission refuses Infinity before any bound check. A value check against
		// `min: Infinity` would refuse x: 1 as well, which is why the cause is asserted.
		{ name: "infinite bound", def: { name: "bad", fields: { x: { type: "number", min: Infinity } } }, error: "fields.x.min must be finite" },
		{ name: "cyclic schema", def: cyclic, error: "fields.loop.fields contains a cycle" },
		// A rejected definition's diagnostics must not run its accessors: they can throw or lie.
		{ name: "accessor name", def: accessorName, error: "name must be a JSON data property" },
	];
	for (const { name, def, error } of cases) {
		assert.deepEqual(parseAndValidate('{"x":1}', def), { ok: false, error: `contract failed: ${error}` }, `${name}: parseAndValidate`);
		assert.throws(() => pinContract(def), { message: `invalid contract: ${error}` }, `${name}: pinContract`);
		assert.throws(() => contractInstructions(def), { message: `invalid contract: ${error}` }, `${name}: contractInstructions`);
	}
	assert.equal(getterCalls, 0, "the name accessor must never run");
});

test("contractInstructions renders DEFAULT_CONTRACT: required result, voting fields and the vote-hygiene hint", () => {
	const text = contractInstructions(DEFAULT_CONTRACT);
	assert.equal(text.split("\n")[0], "--- output contract (default) ---");
	assertLines(text, [
		"- result (string, required)",
		"- confidence (number, 0..1)",
		"- stance (enum, one of: approve | reject | revise)",
		"The object is parsed mechanically. Include every required field; omit fields you have nothing for.",
	]);
	assert.match(text, /BARE option token/, "a contract with a vote field carries the vote-hygiene hint");
	assert.ok(!text.includes("Paths with []"), "a flat contract has no nested-path note");
});

test("contractInstructions renders one-sided bounds, minLength, quoted names and nested paths", () => {
	const def: ContractDef = { name: "shapes", fields: {
		score: { type: "number", min: 0 },
		cap: { type: "number", max: 10 },
		proof: { type: "string", required: true, minLength: 12 },
		"risk-level": { type: "string", required: true },
		plain: { type: "string" },
		tags: { type: "array", items: { type: "string" } },
		findings: { type: "array", required: true, minItems: 1, maxItems: 50, items: { type: "object", fields: {
			line: { type: "integer", required: true, min: 1 },
			severity: { type: "enum", required: true, values: ["low", "medium", "high"] },
		} } },
	} };
	const text = contractInstructions(def);
	assertLines(text, [
		"- score (number, >= 0)",
		"- cap (number, <= 10)",
		"- proof (string, required, min 12 chars)",
		'- "risk-level" (string, required)',
		"- plain (string)",
		"- tags (array)",
		"- tags[] (string)",
		"- findings (array, required, min 1 items, max 50 items)",
		"- findings[] (object)",
		"- findings[].line (integer, required, >= 1)",
		"- findings[].severity (enum, required, one of: low | medium | high)",
		"Paths with [] describe each array item; nested paths describe fields inside that object. Required item fields apply to every item.",
	]);
	assert.ok(!text.includes("BARE option token"), "no vote field, no vote-hygiene hint");
});

test("pinContract hashes the definition stably, independent of key order, and changes with it", () => {
	const pinned = pinContract(DEFAULT_CONTRACT);
	assert.equal(pinned.name, "default");
	assert.match(pinned.hash, /^[0-9a-f]{64}$/);
	assert.equal(pinContract(structuredClone(DEFAULT_CONTRACT)).hash, pinned.hash);
	const reordered = { fields: Object.fromEntries(Object.entries(DEFAULT_CONTRACT.fields).reverse()), name: DEFAULT_CONTRACT.name };
	assert.equal(pinContract(reordered).hash, pinned.hash, "key order must not change the pin");
	const modified = structuredClone(DEFAULT_CONTRACT);
	modified.fields.extra = { type: "string" };
	assert.notEqual(pinContract(modified).hash, pinned.hash);
});

test("a pinned contract is a frozen snapshot the caller's object can no longer change", () => {
	const items = { type: "object" as const, fields: {
		line: { type: "integer" as const, required: true, min: 1 },
		severity: { type: "enum" as const, values: ["low", "high"] },
	} };
	const schema: ContractDef = { name: "pin", fields: { findings: { type: "array", required: true, items } } };
	const pinned = pinContract(schema);
	const before = contractInstructions(pinned.def);
	assert.equal(Object.isFrozen(pinned.def), true);
	assert.equal(Object.isFrozen(pinned.def.fields.findings), true);
	items.fields.line.min = 100;
	items.fields.severity.values.push("critical");
	assert.equal(contractInstructions(pinned.def), before);
	// Line 12 would fail the mutated min of 100 if the pin shared the caller's object.
	const value = { findings: [{ line: 12, severity: "low" }] };
	assert.deepEqual(parseAndValidate(JSON.stringify(value), pinned.def), { ok: true, value });
	assert.notEqual(pinContract(schema).hash, pinned.hash);
});

test("installedContractNames always lists the built-in default first and never duplicates it", () => {
	assert.deepEqual(installedContractNames({}), ["default"]);
	assert.deepEqual(installedContractNames({ finding: {} as never, default: {} as never }), ["default", "finding"]);
});
