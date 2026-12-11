import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeEngine } from "../../src/engine/adapter.ts";

test("a real Pi startup failure keeps private models.json excerpts out of the worker result", async (t) => {
	const cwd = await mkdtemp(join(tmpdir(), "persona-child-models-test-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	await writeFile(join(cwd, "models.json"), '{"providers":PROBEMARKER}');
	const cli = fileURLToPath(new URL("./cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
	const engine = makeEngine({ cwd, resolveAgent: () => ({ name: "worker", source: "test", systemPrompt: "" }),
		childOptions: { resolveInvocation: (args) => ({ command: process.execPath, args: [cli, "--no-extensions", ...args] }),
			env: { PI_CODING_AGENT_DIR: cwd, PI_AGENT_DIR: cwd, PI_OFFLINE: "1", HOME: cwd, USERPROFILE: cwd } } });
	const result = await engine.run({ agent: "worker", task: "probe", model: "local/test-model", mcp: true });
	assert.equal(result.ok, false);
	assert.match(result.error ?? "", /models\.json/);
	assert.doesNotMatch(JSON.stringify(result), /PROBEMARK|persona-child-models-test-|Unexpected token/);
	assert.doesNotMatch(result.error ?? "", /mcp:true leg never completed a turn|OAuth/);
	assert.equal(result.failureKind, "agent", "unframed text after the configuration warning cannot authorize a provider reroute");
});
