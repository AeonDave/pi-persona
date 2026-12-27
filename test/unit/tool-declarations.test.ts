import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { fauxToolCall, validateToolArguments } from "@earendil-works/pi-ai";
import { declarations, schemaShape } from "../../scripts/lib/tool-declarations.ts";
import { withEvalWorkspace } from "../../scripts/lib/eval-workspace.ts";
import persona from "../../src/extension.ts";

test("provider-facing declarations keep compact, closed action sets in a seeded SDK session", async () => {
	await withEvalWorkspace(undefined, async root => {
		const tools = await declarations(join(root, "profile"), persona);
		const actions = {
			timer: ["arm", "cancel", "list", "now"],
			script: ["run", "list", "stop", "result"],
			monitor: ["arm", "list", "cancel", "result"],
			intercom: ["peek", "result", "results", "conversations", "forget", "steer", "stop", "list", "message", "reply", "send"],
		};
		for (const [name, expected] of Object.entries(actions)) {
			const tool = tools.find(t => t.name === name)!;
			const params = tool.parameters as { properties: { action: { enum: string[] } } };
			assert.deepEqual(params.properties.action.enum, expected, name);
			for (const action of expected) assert.equal(validateToolArguments(tool, fauxToolCall(name, { action })).action, action);
			for (const action of ["wait", "", "invented", null]) assert.throws(() => validateToolArguments(tool, fauxToolCall(name, { action })));
		}
		const personaTools = tools.filter(t => !["read", "bash", "edit", "write", "grep", "find", "ls"].includes(t.name));
		assert.ok(Buffer.byteLength(JSON.stringify(personaTools)) < 20_000, "ten tool declarations; baseline 23,708 UTF-8 bytes");
	});
});

test("comparison ignores help and equivalent literal encodings, never fields, requiredness or bounds", () => {
	const old = { anyOf: [{ type: "string", const: "open" }, { type: "string", const: "close" }], description: "actions" };
	assert.deepEqual(schemaShape(old), { type: "string", enum: ["open", "close"] });
	const shape = { properties: { description: { type: "string", maxLength: 3 } }, required: ["description"] };
	assert.deepEqual(schemaShape(shape), shape);
	assert.notDeepEqual(schemaShape({ ...shape, required: [] }), schemaShape(shape));
	assert.notDeepEqual(schemaShape({ ...old, maxLength: 3 }), schemaShape(old));
});
