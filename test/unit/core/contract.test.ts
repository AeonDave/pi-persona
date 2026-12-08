// A reply becomes a validated value through `parseAndValidate`, the one production path:
// extract a JSON candidate, parse it, admit the data, check it against the contract.
// Definition admission, instructions and pinning are in contract-definition.test.ts.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

import { type ContractDef, DEFAULT_CONTRACT, extractJsonCandidate, parseAndValidate, parseContract } from "../../../src/core/contract.ts";
import { CONTRACT_LIMITS, inspectContractData } from "../../../src/core/contract-data.ts";

/** What `parseAndValidate` returns when a parsed candidate fails the contract. */
const failed = (def: ContractDef, errors: string[]) => ({ ok: false, error: `contract ${def.name} failed: ${errors.join("; ")}` });

const findingsDef = (): ContractDef => ({
	name: "findings",
	fields: {
		result: { type: "string", required: true },
		findings: {
			type: "array", required: true, maxItems: 50,
			items: { type: "object", fields: {
				file: { type: "string", required: true, minLength: 1 },
				line: { type: "integer", required: true, min: 1 },
				severity: { type: "enum", required: true, values: ["low", "medium", "high"] },
				evidence: { type: "string", required: true, minLength: 12 },
			} },
		},
	},
});

const validFindings = () => ({ result: "one finding", findings: [{ file: "src/app.ts", line: 12, severity: "high", evidence: "request /demo returned 500" }] });

test("extractJsonCandidate recovers the answer JSON from fenced and prose-wrapped replies", () => {
	const cases: Array<{ name: string; reply: string; expected: unknown }> = [
		// The magi bug: a member wrapped its JSON in a ```json fence, a raw JSON.parse threw and
		// every member's vote was excluded as invalid output.
		{ name: "json fence (magi)", reply: '```json\n{"result": "ship it", "vote": "json", "confidence": 0.95}\n```', expected: { result: "ship it", vote: "json", confidence: 0.95 } },
		{ name: "fence without a language tag", reply: '```\n{"a":1}\n```', expected: { a: 1 } },
		{ name: "prose before and after a bare object", reply: 'Here you go:\n{"a":1}\nHope it helps!', expected: { a: 1 } },
		{ name: "fenced array", reply: "```json\n[1, 2, 3]\n```", expected: [1, 2, 3] },
		{ name: "closing brace inside a string value", reply: '{"result": "use } here"}', expected: { result: "use } here" } },
		// The verifier bug: a report quoting `${x}` or {brace} in prose, then a fenced answer. Only a
		// fence spanning the whole output was unwrapped; the fallback sliced from the first prose
		// brace, produced invalid JSON and failed a correct leg.
		{ name: "braces in prose before a fence (verifier bug)", reply: 'Ran `${x}` interpolation and a {brace} in prose.\n\n```json\n{"result":"ok","confidence":0.9}\n```', expected: { result: "ok", confidence: 0.9 } },
		// The contract asks for the answer last, so an earlier fence is quoted evidence.
		{ name: "last of several fences", reply: '```js\nconst x = { a: 1 };\n```\n\nReport done.\n\n```json\n{"result":"ship it"}\n```', expected: { result: "ship it" } },
		{ name: "markdown table before a fence", reply: '| cmd | code |\n|---|---|\n| a | 0 |\n\n```json\n{"result":"ok"}\n```', expected: { result: "ok" } },
		{ name: "prose after the closing fence", reply: '```json\n{"result":"ok"}\n```\n\nDone.', expected: { result: "ok" } },
		{ name: "nested objects after braced prose", reply: 'some prose {not json}.\n{"data":{"inner":{"deep":true}}}', expected: { data: { inner: { deep: true } } } },
		{ name: "code braces in prose before a bare object", reply: 'Code: if (x) { y() }\n\n{"result":"pass"}', expected: { result: "pass" } },
		// A correct answer followed by prose that itself parses as JSON ("[2]") used to return the
		// token as THE candidate: the real object was never tried and the leg failed "expected a
		// JSON object".
		{ name: "trailing [2] token after the answer", reply: '{"result":"ship it","vote":"x"}\n\nI picked option [2] because of the above.', expected: { result: "ship it", vote: "x" } },
		// With no object anywhere, the first array that parses wins over a later malformed slice.
		{ name: "array before braced prose", reply: "[1, 2] (see {notes})", expected: [1, 2] },
		// A one-character candidate counts as parseable, so it beats the malformed slice after it.
		{ name: "fenced scalar before braced prose", reply: "```json\n7\n```\nSee {notes}.", expected: 7 },
	];
	for (const { name, reply, expected } of cases) {
		const candidate = extractJsonCandidate(reply);
		assert.doesNotThrow(() => JSON.parse(candidate), `${name}: candidate is not JSON: ${candidate}`);
		assert.deepEqual(JSON.parse(candidate), expected, name);
	}
	// Clean JSON is returned as given, not re-serialised.
	assert.equal(extractJsonCandidate('{"a":1}'), '{"a":1}');
	// When nothing parses, the trimmed text comes back, so the caller's JSON.parse fails on the reply itself.
	for (const reply of ["{bad} {worse}", "{bad} {worse}.", "  plain prose  ", ""]) assert.equal(extractJsonCandidate(reply), reply.trim());
});

test("parseAndValidate walks candidates until one VALIDATES, not just parses", () => {
	const trickyStrings = { result: "a } b", path: "C:\\{dir}\\", quote: 'say \\"}" ok' };
	const cases: Array<{ name: string; reply: string; expected: object }> = [
		{ name: "fenced answer", reply: '```json\n{"result":"hi"}\n```', expected: { ok: true, value: { result: "hi" } } },
		{ name: "prose before the answer", reply: 'prose first…\n{"result":"ok","vote":"a","confidence":0.8}', expected: { ok: true, value: { result: "ok", vote: "a", confidence: 0.8 } } },
		// "[2]" parses but is not a contract object; the real object behind it is.
		{ name: "trailing [2] token", reply: '{"result":"ship it","vote":"x"}\n\nI picked option [2] because of the above.', expected: { ok: true, value: { result: "ship it", vote: "x" } } },
		// The balanced slice from the last "}" spans into the prose and fails; the earlier object is the answer.
		{ name: "trailing braced prose", reply: '{"result":"ship it"}\n\nDone {thanks}.', expected: { ok: true, value: { result: "ship it" } } },
		// A genuinely invalid output reports the errors of the best parseable candidate, not of a later garbage one.
		{ name: "only an array parses", reply: '### 1. finding\n\n[{"a":1}]', expected: failed(DEFAULT_CONTRACT, ["expected a JSON object"]) },
		// The backwards scan must stay string-aware: braces inside string values, a quote escaped
		// by one or three backslashes and a value ending in an escaped backslash. The braced prose
		// before the answer cannot be sliced together with it, and the "." right after the
		// closer makes an over-long slice fail.
		{ name: "braces, escaped quotes and backslashes inside strings", reply: `Note {x}.\nAnswer: ${JSON.stringify(trickyStrings)}. Done`, expected: { ok: true, value: trickyStrings } },
		// After a parseable slice that fails, the scan resumes at the very next character.
		{ name: "failing object right after the answer", reply: '{"result":"real"}{"confidence":5}', expected: { ok: true, value: { result: "real" } } },
		// A malformed slice is not skipped as a unit: the answer inside it is still found.
		{ name: "malformed slice enclosing the answer", reply: 'Result {see: {"result":"ok"}}', expected: { ok: true, value: { result: "ok" } } },
		// A one-character reply is still a candidate, bare or fenced, and is refused for its shape.
		{ name: "bare scalar", reply: "7", expected: failed(DEFAULT_CONTRACT, ["expected a JSON object"]) },
		{ name: "fenced scalar", reply: "```json\n7\n```", expected: failed(DEFAULT_CONTRACT, ["expected a JSON object"]) },
		// No parseable JSON at all keeps the classic error.
		{ name: "no JSON at all", reply: "no json here", expected: failed(DEFAULT_CONTRACT, ["output was not valid JSON"]) },
		{ name: "plain prose", reply: "definitely not json", expected: failed(DEFAULT_CONTRACT, ["output was not valid JSON"]) },
	];
	for (const { name, reply, expected } of cases) assert.deepEqual(parseAndValidate(reply, DEFAULT_CONTRACT), expected, name);
});

test("JSON recovery bounds every closer attempt, including unmatched and repeated malformed slices", () => {
	// The backwards scan spends one of its 64 attempts per closer, so padding a reply with
	// closers cannot make recovery quadratic. Behind 63 strays the answer's own closer is the
	// 64th attempt and is still found; behind 64 or 65 it is out of reach.
	const answer = '{"result":"bounded answer"}';
	const accepted = { ok: true, value: { result: "bounded answer" } };
	assert.deepEqual(parseAndValidate(`${answer}\n${"}".repeat(63)}`, DEFAULT_CONTRACT), accepted);
	for (const suffix of ["}".repeat(64), "}".repeat(65), "{noise}".repeat(64), "{noise}".repeat(65)]) {
		const label = `${suffix.slice(0, 7)} x${suffix.length / (suffix.startsWith("{") ? 7 : 1)}`;
		assert.deepEqual(parseAndValidate(`${answer}\n${suffix}`, DEFAULT_CONTRACT), failed(DEFAULT_CONTRACT, ["output was not valid JSON"]), `${label}: malformed closers must spend the search budget even without a new candidate`);
		assert.deepEqual(parseAndValidate(`\`\`\`json\n${answer}\n\`\`\`\n${suffix}`, DEFAULT_CONTRACT), accepted, `${label}: an explicit JSON fence is admitted without a prose scan`);
	}
});

test("a complete JSON reply is authoritative: an inner object cannot stand in for it", () => {
	const def = findingsDef();
	const invalid = JSON.stringify({ result: "outer", findings: [{ line: 1.5 }], quoted: validFindings() });
	const outerErrors = failed(def, [
		"missing required field: findings[0].file",
		"field findings[0].line must be an integer",
		"missing required field: findings[0].severity",
		"missing required field: findings[0].evidence",
	]);
	const cases: Array<{ name: string; reply: string; expected: object }> = [
		{ name: "bare reply quoting a valid object", reply: invalid, expected: outerErrors },
		{ name: "fenced reply quoting a valid object", reply: `\`\`\`json\n${invalid}\n\`\`\``, expected: outerErrors },
		{ name: "prose-wrapped reply quoting a valid object", reply: `Report:\n${invalid}`, expected: outerErrors },
		{ name: "array holding a valid object", reply: JSON.stringify([validFindings()]), expected: failed(def, ["expected a JSON object"]) },
		{ name: "forbidden key beside a valid object", reply: `{"result":"outer","findings":[],"__proto__":{},"quoted":${JSON.stringify(validFindings())}}`, expected: failed(def, ["__proto__ is a forbidden key"]) },
		// Only a nested excerpt is shut out: a separate complete answer after quoted evidence still wins.
		{ name: "separate answer after a quoted invalid object", reply: `Quoted invalid object: ${invalid}\n\nAnswer:\n${JSON.stringify(validFindings())}`, expected: { ok: true, value: validFindings() } },
	];
	for (const { name, reply, expected } of cases) assert.deepEqual(parseAndValidate(reply, def), expected, name);
});

test("parseAndValidate accepts conforming values and reports every violation at its exact path", () => {
	const proofDef: ContractDef = { name: "proof", fields: { proof: { type: "string", required: true, minLength: 12 } } };
	const matrixDef: ContractDef = { name: "matrix", fields: {
		matrix: { type: "array", required: true, minItems: 1, maxItems: 2, items: { type: "array", minItems: 1, items: { type: "boolean" } } },
		meta: { type: "object", fields: { score: { type: "number", min: 0, max: 1 } } },
	} };
	// A top-level name that is not an identifier is quoted, not printed as a bracket path.
	const riskDef: ContractDef = { name: "risk", fields: { "risk-level": { type: "string", required: true }, plain: { type: "string" } } };
	const riskFreeDef: ContractDef = { name: "optional", fields: { note: { type: "string" } } };
	// Rows without `errors` must be accepted and returned unchanged.
	const cases: Array<{ name: string; def: ContractDef; value: unknown; errors?: string[] }> = [
		{ name: "minimal default answer", def: DEFAULT_CONTRACT, value: { result: "done" } },
		{ name: "string reply", def: DEFAULT_CONTRACT, value: "nope", errors: ["expected a JSON object"] },
		{ name: "array reply", def: DEFAULT_CONTRACT, value: ["a"], errors: ["expected a JSON object"] },
		{ name: "missing required field", def: DEFAULT_CONTRACT, value: { output: "x" }, errors: ["missing required field: result"] },
		{ name: "wrong string type", def: DEFAULT_CONTRACT, value: { result: 123 }, errors: ["field result must be a string"] },
		{ name: "enum member", def: DEFAULT_CONTRACT, value: { result: "x", stance: "approve" } },
		{ name: "enum outsider", def: DEFAULT_CONTRACT, value: { result: "x", stance: "bogus" }, errors: ["field stance must be one of: approve, reject, revise"] },
		{ name: "number in bounds", def: DEFAULT_CONTRACT, value: { result: "x", confidence: 0.5 } },
		{ name: "number at min", def: DEFAULT_CONTRACT, value: { result: "x", confidence: 0 } },
		{ name: "number at max", def: DEFAULT_CONTRACT, value: { result: "x", confidence: 1 } },
		{ name: "number above max", def: DEFAULT_CONTRACT, value: { result: "x", confidence: 2 }, errors: ["field confidence must be <= 1"] },
		{ name: "wrong number type", def: DEFAULT_CONTRACT, value: { result: "x", confidence: "high" }, errors: ["field confidence must be a number"] },
		// minLength is what makes a proof substantive: present-but-empty must not pass.
		{ name: "empty proof", def: proofDef, value: { proof: "" }, errors: ["field proof must be at least 12 characters"] },
		{ name: "short proof", def: proofDef, value: { proof: "short" }, errors: ["field proof must be at least 12 characters"] },
		{ name: "substantive proof", def: proofDef, value: { proof: "curl … → HTB{live_flag_from_exploit}" } },
		{ name: "nested record with unknown extra field", def: findingsDef(), value: { ...validFindings(), note: { reviewed: true } } },
		{ name: "empty required array", def: findingsDef(), value: { result: "none", findings: [] } },
		{ name: "every nested violation", def: findingsDef(), value: { result: "bad", findings: [{ file: "", line: 1.5, severity: "critical", evidence: null }] }, errors: [
			"field findings[0].file must be at least 1 characters",
			"field findings[0].line must be an integer",
			"field findings[0].severity must be one of: low, medium, high",
			"missing required field: findings[0].evidence",
		] },
		{ name: "non-array for an array field", def: findingsDef(), value: { result: "x", findings: "none" }, errors: ["field findings must be an array"] },
		{ name: "null array item", def: findingsDef(), value: { result: "bad", findings: [null] }, errors: ["field findings[0] must be an object"] },
		{ name: "array of arrays", def: matrixDef, value: { matrix: [[true, false]] } },
		{ name: "optional nested object", def: matrixDef, value: { matrix: [[true]], meta: { score: 0.5 } } },
		{ name: "inner item type", def: matrixDef, value: { matrix: [[true, 1]] }, errors: ["field matrix[0][1] must be a boolean"] },
		{ name: "outer minItems", def: matrixDef, value: { matrix: [] }, errors: ["field matrix must contain at least 1 items"] },
		{ name: "outer maxItems", def: matrixDef, value: { matrix: [[true], [true], [true]] }, errors: ["field matrix must contain at most 2 items"] },
		{ name: "inner minItems", def: matrixDef, value: { matrix: [[]] }, errors: ["field matrix[0] must contain at least 1 items"] },
		{ name: "quoted top-level name", def: riskDef, value: {}, errors: ['missing required field: "risk-level"'] },
		// With nothing required, only the shape check refuses a non-object. A whole JSON reply is
		// final, so the "{}" inside a JSON string is never tried as the answer.
		{ name: "array, nothing required", def: riskFreeDef, value: [], errors: ["expected a JSON object"] },
		{ name: "string holding an object, nothing required", def: riskFreeDef, value: "{}", errors: ["expected a JSON object"] },
	];
	for (const { name, def, value, errors } of cases) {
		assert.deepEqual(parseAndValidate(JSON.stringify(value), def), errors ? failed(def, errors) : { ok: true, value }, name);
	}
	// A fenced reply keeps its unknown extra fields too.
	const extra = { ...validFindings(), note: { reviewed: true } };
	assert.deepEqual(parseAndValidate(`Report.\n\`\`\`json\n${JSON.stringify(extra)}\n\`\`\``, findingsDef()), { ok: true, value: extra });
});

test("hostile or oversized data is refused even in unknown extra fields", () => {
	const def = findingsDef();
	const finding = validFindings().findings[0];
	let deep: unknown = true;
	for (let i = 0; i < 40; i++) deep = { child: deep };
	// 4 nodes before the last inner array, 9 full inner arrays of 1 + 1024, then 1 + `last`:
	// 770 brings the total to exactly 10,000.
	const nodes = (last: number) => ({ result: "x", findings: [], extra: [...Array.from({ length: 9 }, () => Array(1024).fill(0)), Array(last).fill(0)] });
	const chain = (depth: number): unknown => (depth === 0 ? 0 : { a: chain(depth - 1) });
	// Keys count as characters too: "result" and "findings" add 14.
	const chars = (over: number) => ({ result: "x".repeat(CONTRACT_LIMITS.valueChars - 14 + over), findings: [] });
	// Each row is also over a later limit (the 1025 items exceed maxItems 50); the exact cause
	// proves data admission runs first, on the production path.
	const cases: Array<{ name: string; reply: string; error: string }> = [
		...["__proto__", "constructor", "prototype"].map((key) => ({ name: `${key} key`, reply: `{"result":"x","findings":[],"extra":{"${key}":true}}`, error: `extra.${key} is a forbidden key` })),
		{ name: "array over 1024 items", reply: JSON.stringify({ result: "large", findings: Array.from({ length: 1025 }, () => finding) }), error: "findings exceeds 1024 items" },
		{ name: "extra nested 40 deep", reply: JSON.stringify({ ...validFindings(), extra: deep }), error: `extra${".child".repeat(16)} exceeds maximum depth 16` },
		{ name: "extra over 10000 nodes", reply: JSON.stringify({ ...validFindings(), extra: Array.from({ length: 1024 }, () => Array(16).fill(0)) }), error: "value exceeds 10000 nodes" },
		{ name: "one node past the limit, by key count", reply: JSON.stringify(nodes(771)), error: "value exceeds 10000 nodes" },
		// Single-key objects never trip the per-container key count, only the running node count.
		{ name: "over 10000 nodes in small objects", reply: JSON.stringify({ result: "x", findings: [], extra: Array.from({ length: 1000 }, () => chain(9)) }), error: "value exceeds 10000 nodes" },
		{ name: "one character past the limit", reply: JSON.stringify(chars(1)), error: "value exceeds 1048576 characters" },
	];
	for (const { name, reply, error } of cases) assert.deepEqual(parseAndValidate(reply, def), failed(def, [error]), name);
	for (const [name, value] of [["exactly 10000 nodes", nodes(770)], ["exactly 1048576 characters", chars(0)]] as const) {
		assert.deepEqual(parseAndValidate(JSON.stringify(value), def), { ok: true, value }, name);
	}
	// 50 empty items carry 200 violations; the report stops at the first 32, in field order.
	const wrong = JSON.stringify({ result: "wrong", findings: Array.from({ length: 50 }, () => ({})) });
	const first32 = Array.from({ length: 8 }, (_, i) => ["file", "line", "severity", "evidence"].map((key) => `missing required field: findings[${i}].${key}`)).flat();
	assert.deepEqual(parseAndValidate(wrong, def), failed(def, first32));
	// The same cap holds for missing top-level fields, which are recorded without the item loop.
	const flat: ContractDef = { name: "flat", fields: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, { type: "string", required: true }])) };
	assert.deepEqual(parseAndValidate("{}", flat), failed(flat, Array.from({ length: 32 }, (_, i) => `missing required field: f${i}`)));
});

test("data JSON cannot express fails closed without throwing or running an accessor", () => {
	// JSON.parse never yields these, so they cannot reach parseAndValidate as values; they are
	// checked where admission lives, with the limits applied to returned values.
	const inspect = (value: unknown) => inspectContractData(value, CONTRACT_LIMITS.valueDepth, CONTRACT_LIMITS.valueChars);
	const cyclic: Record<string, unknown> = validFindings();
	cyclic.self = cyclic;
	let getterCalls = 0;
	const accessor = Object.defineProperty(validFindings(), "extra", { enumerable: true, get() { getterCalls++; throw new Error("must not run"); } });
	const cases: Array<{ name: string; value: unknown; error: string }> = [
		{ name: "cycle", value: cyclic, error: "self contains a cycle" },
		{ name: "Date", value: { ...validFindings(), extra: new Date() }, error: "extra must be a JSON object" },
		{ name: "Infinity", value: { ...validFindings(), extra: Infinity }, error: "extra must be finite" },
		{ name: "accessor", value: accessor, error: "extra must be a JSON data property" },
		{ name: "function", value: { ...validFindings(), extra: () => 0 }, error: "extra must contain only JSON values" },
		{ name: "symbol key", value: { ...validFindings(), extra: { [Symbol("s")]: 1 } }, error: "extra contains a non-JSON key" },
		{ name: "named property on an array", value: { ...validFindings(), extra: Object.assign([1], { note: 2 }) }, error: "extra[note] is not an array index" },
		{ name: "sparse array", value: { ...validFindings(), extra: [1, , 3] }, error: "extra must not contain missing array items" },
	];
	for (const { name, value, error } of cases) assert.equal(inspect(value), error, name);
	assert.equal(getterCalls, 0, "the accessor must never run");
});

test("a hostile oversized key cannot inflate the contract failure message", () => {
	// Path segments are clipped to 64 characters, so a 400,000-character key costs a short line.
	const hostile = parseAndValidate(`{"result":"x","${"k".repeat(400_000)}":{"__proto__":1}}`, DEFAULT_CONTRACT);
	assert.deepEqual(hostile, failed(DEFAULT_CONTRACT, [`${"k".repeat(64)}....__proto__ is a forbidden key`]));
	const atLimit = parseAndValidate(`{"result":"x","${"k".repeat(64)}":{"__proto__":1}}`, DEFAULT_CONTRACT);
	assert.deepEqual(atLimit, failed(DEFAULT_CONTRACT, [`${"k".repeat(64)}.__proto__ is a forbidden key`]), "a 64-character segment is not clipped");
	// Even short paths add up: the whole message is clipped to 2,000 characters.
	const wide: ContractDef = { name: "wide", fields: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`${"f".repeat(60)}${i}`, { type: "string", required: true }])) };
	const all = failed(wide, Array.from({ length: 32 }, (_, i) => `missing required field: ${"f".repeat(60)}${i}`)).error;
	assert.ok(all.length > 2_000, "the fixture must exceed the clip");
	assert.deepEqual(parseAndValidate("{}", wide), { ok: false, error: `${all.slice(0, 2_000)}...` });
});

test("the shipped finding contract requires live-exploit provenance (a substantive proof)", () => {
	const parsed = parseContract(readFileSync(new URL("../../../contracts/finding.contract.json", import.meta.url), "utf-8"));
	if (!parsed.ok) return assert.fail(`finding.contract.json: ${parsed.error}`);
	const def = parsed.def;
	assert.equal(def.name, "finding");
	assert.equal(def.fields.result?.required, true);
	assert.equal(def.fields.proof?.required, true);
	assert.ok((def.fields.proof?.minLength ?? 0) > 0, "proof carries a non-empty floor");
	assert.deepEqual(parseAndValidate('{"result":"rooted"}', def), failed(def, ["missing required field: proof"]));
	const proven = { result: "rooted", proof: "id → uid=0(root) via CVE-2021-4034 pkexec, live" };
	assert.deepEqual(parseAndValidate(JSON.stringify(proven), def), { ok: true, value: proven });
});

test("the optional shipped findings contract validates file, integer line, severity and evidence", () => {
	const parsed = parseContract(readFileSync(new URL("../../../contracts/findings.contract.json", import.meta.url), "utf8"));
	if (!parsed.ok) return assert.fail(`findings.contract.json: ${parsed.error}`);
	const def = parsed.def;
	assert.equal(def.name, "findings");
	for (const [name, value] of [["one finding", validFindings()], ["no findings", { result: "none", findings: [] }]] as const) {
		assert.deepEqual(parseAndValidate(JSON.stringify(value), def), { ok: true, value }, name);
	}
	const bad = { result: "bad", findings: [{ file: "a", line: 0, severity: "bogus", evidence: "" }] };
	assert.deepEqual(parseAndValidate(JSON.stringify(bad), def), failed(def, [
		"field findings[0].line must be >= 1",
		"field findings[0].severity must be one of: low, medium, high, critical",
		"field findings[0].evidence must be at least 12 characters",
	]));
});
