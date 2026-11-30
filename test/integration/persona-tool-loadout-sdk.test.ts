import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import piPersona from "../../src/extension.ts";
import { tempDir } from "../setup/temp-dir.ts";

test("Pi SDK persona switching preserves explicit native defaults and hard exclusions", { timeout: 20_000 }, async (t) => {
	process.env.PI_PERSONA_PERSIST = "off";
	t.after(() => { delete process.env.PI_PERSONA_PERSIST; });
	const dir = tempDir("pi-persona-tool-loadout-");
	const agentsDir = join(dir, ".pi", "agents");
	await mkdir(agentsDir, { recursive: true });
	await writeFile(join(agentsDir, "no-find.md"), "---\nname: no-find\npersona: true\ntools:\n  deny: [find]\n---\nNo file finding.\n");
	await writeFile(join(agentsDir, "searcher.md"), "---\nname: searcher\npersona: true\ntools:\n  allow: [read, grep, ls]\n---\nSearch text.\n");
	const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null,
		modelsStorePath: join(dir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	for (const scenario of ["deny", "allow", "independent host changes", "reload"] as const) {
		await t.test(scenario, async () => {
			const settings = SettingsManager.inMemory({ defaultTools: ["+find"], retry: { enabled: false }, compaction: { enabled: false } });
			const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings,
				noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
				extensionFactories: [piPersona, (pi) => pi.registerTool({
					name: "independent_tool", label: "Independent tool", description: "A tool enabled after startup.",
					defaultActive: false, parameters: Type.Object({}), execute: async () => { throw new Error("Unexpected tool execution"); },
				})],
			});
			await loader.reload();
			const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime,
				settingsManager: settings, resourceLoader: loader, sessionManager: SessionManager.inMemory(dir), excludeTools: ["ls"],
			});
			try {
				const errors: unknown[] = [];
				await session.bindExtensions({ mode: "rpc", onError: (error) => errors.push(error) });
				await session.prompt("/persona off");
				const active = () => new Set(session.getActiveToolNames());
				const baseline = active();
				assert.ok(baseline.has("find") && !baseline.has("grep"));
				assert.ok(session.getAllTools().some(({ name }) => name === "grep"), "grep is registered and can be explicitly granted");
				if (scenario === "deny") {
					await session.prompt("/persona no-find");
					assert.deepEqual(active(), new Set([...baseline].filter((name) => name !== "find")));
				} else {
					await session.prompt("/persona searcher");
					assert.deepEqual(active(), new Set(["read", "grep", "delegate"]));
				}
				if (scenario === "independent host changes") {
					session.setActiveToolsByName(["delegate", "grep", "independent_tool"]);
					baseline.delete("read");
					baseline.add("independent_tool");
				}
				if (scenario === "reload") {
					process.env.PI_PERSONA_DEFAULT = "searcher";
					await session.reload();
					assert.deepEqual(active(), new Set(["read", "grep", "delegate"]), "reload reapplies the selected persona");
				}
				const retained = [...active()].filter((name) => baseline.has(name));
				await session.prompt("/persona off");
				assert.deepEqual(active(), baseline);
				assert.deepEqual(session.getActiveToolNames(), [...retained, ...[...baseline].filter((name) => !retained.includes(name))],
					"Pi retains active-tool order and appends the restored tools in their previous relative order");
				assert.deepEqual(errors, []);
			} finally {
				delete process.env.PI_PERSONA_DEFAULT;
				await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
				session.dispose();
			}
		});
	}
});
