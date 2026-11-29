import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { makeInProcessEngine } from "../../../src/engine/inproc.ts";

async function missingModel(registry: ModelRegistry, cwd: string) {
	const engine = makeInProcessEngine({
		cwd, modelRegistry: registry, resolveAgent: () => ({ name: "worker", source: "test", systemPrompt: "" }),
		createSession: async () => assert.fail("model resolution should reject before creating a session"),
	});
	return engine.run({ agent: "worker", task: "probe", model: "local/test-model" });
}

test("an invalid models.json names the profile configuration in the in-process rejection without relaying its contents", async (t) => {
	const cwd = await mkdtemp(join(tmpdir(), "persona-registry-test-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const modelsPath = join(cwd, "models.json");
	const contents = { providers: {
		local: { api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1", models: [{ id: "test-model", contextWindow: "32000" }] },
		"private-provider-marker": false,
	} };
	await writeFile(modelsPath, JSON.stringify(contents));
	const runtime = await ModelRuntime.create({
		authPath: join(cwd, "auth.json"), modelsPath, modelsStorePath: join(cwd, "models-store.json"),
		allowModelNetwork: false, refreshOnCreate: false,
	});
	const registry = new ModelRegistry(runtime);
	assert.match(registry.getError() ?? "", /^Invalid models\.json schema:[\s\S]*private-provider-marker/);
	assert.ok(registry.getAll().length > 0, "the built-in candidates still exist when the custom configuration was rejected");
	const result = await missingModel(registry, cwd);
	assert.equal(result.failureKind, "unknown-model");
	assert.equal(result.usage.turns, 0);
	assert.match(result.error ?? "", /models\.json/);
	assert.doesNotMatch(result.error ?? "", /private-provider-marker|persona-registry-test-|try e\.g\./);
});

test("a provider or availability diagnostic cannot impersonate a models.json failure", async () => {
	for (const prefix of ['Provider "unrelated": ', "Availability refresh: "]) {
		const registry = {
			find: () => undefined, getAll: () => [{ provider: "known", id: "candidate" }],
			getError: () => prefix + "private-provider-marker\n\nInvalid models.json schema: private-marker",
		} as unknown as ModelRegistry;
		const result = await missingModel(registry, ".");
		assert.equal(result.failureKind, "unknown-model");
		assert.match(result.error ?? "", /try e\.g\.: known\/candidate/);
		assert.doesNotMatch(result.error ?? "", /models\.json|private-marker|private-provider-marker/);
	}
});
