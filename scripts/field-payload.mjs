/** Checkout-only calibration, not inference. Stop at serialization, with a second stop at fetch.
 * No user profile, historical arguments, model-generated code or dynamic shell commands. */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createBashTool, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { withEvalWorkspace } from "./lib/eval-workspace.ts";
import { fieldCheckTool, FIELD_RULE } from "./lib/field-check.ts";

// Probe Pi itself separately from field admission. None of these constants is allowed
// through the experiment's grant. Never substitute historical proposals here.
async function calibrate(cwd, tool) {
	await writeFile(join(cwd, "check.cjs"), 'console.log("CALIBRATION");', { flag: "wx" });
	for (const timeout of [0, -1, 1.5, 301, 120000]) {
		const run = () => tool.execute("calibration", { command: "node check.cjs", timeout }, AbortSignal.timeout(10_000));
		if (timeout <= 0) await assert.rejects(run, /Invalid timeout/);
		else {
			const result = await run();
			assert.equal(result.structuredContent?.exit_code, 0);
			assert.equal(result.structuredContent.output.trim(), "CALIBRATION");
		}
		console.log(JSON.stringify({ calibration: true, timeout, outcome: timeout <= 0 ? "rejected" : "passed" }));
	}
}

async function inspect(runtime, model, tool, cell) {
	const strict = cell === "A" || cell === "B";
	const range = cell === "B" || cell === "D";
	// Change only the serialized interface, never the installed native tool or its validator.
	const declaration = { name: tool.name, parameters: tool.parameters, description: tool.description };
	if (strict) declaration.constrainedSampling = tool.constrainedSampling;

	let summary;
	const response = await runtime.completeSimple(model, {
		messages: [{ role: "user", content: "Offline schema sample.", timestamp: 0 }], tools: [range ? fieldCheckTool(declaration) : declaration],
	}, {
		reasoning: "low", maxTokens: 1536, deferred: false, maxRetries: 0, cacheRetention: "none",
		onPayload(payload) {
			const extra = payload.input?.filter(item => item.type === "additional_tools").flatMap(item => item.tools) ?? [];
			const bash = [...(payload.tools ?? []), ...extra].find(t => t.name === "bash");
			if (bash) summary = { id: model.id, cell, additional: extra.includes(bash), strict: bash.strict,
				range: bash.description.includes(FIELD_RULE), required: bash.parameters.required, timeout: bash.parameters.properties.timeout };
			throw new Error("intentional stop before dispatch");
		},
	});
	assert.equal(response.stopReason, "error");
	assert.ok(summary?.timeout, "Bash schema not observed; do not infer a missing field");
	assert.equal(summary.range, range);
	assert.equal(summary.strict, strict);
	assert.equal(summary.required.includes("timeout"), strict);
	console.log(JSON.stringify(summary));
}

const original = globalThis.fetch;
let requests = 0;
globalThis.fetch = async () => { requests++; throw new Error("offline only"); };
try {
	await withEvalWorkspace(undefined, async (root, cwd) => {
		const tool = createBashTool(cwd);
		await calibrate(cwd, tool);
		const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: null,
			modelsStorePath: join(root, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
		try {
			await runtime.setRuntimeApiKey("openai", "sk-offline-synthetic-fixture");
			for (const id of ["gpt-6.1-terra", "gpt-6-luna"]) {
				const model = runtime.getPhysicalModel("openai", id);
				assert.ok(model?.provider === "openai" && model.id === id && model.api === "openai-responses");
				for (const cell of ["A", "B", "C", "D"]) await inspect(runtime, model, tool, cell);
			}
		} finally { await runtime.dispose(); }
	});
	assert.equal(requests, 0);
} finally { globalThis.fetch = original; }
