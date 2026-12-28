import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemMessage, getSystemMessageText, type Context } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { loadDefinitions } from "../../src/loader.ts";
import { parsePersona } from "../../src/persona/persona.ts";
import { tempDir } from "../setup/temp-dir.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const skillFile = join(root, "skills", "persona-authoring", "SKILL.md");

test("the packaged authoring skill is listed by metadata only and its loaded example selects a supervisor", { timeout: 60_000 }, async (t) => {
	const dir = tempDir("pi-persona-authoring-");
	const agentDir = process.env.PI_CODING_AGENT_DIR!;
	// Keep the developer's ~/.agents skills out of this session.
	const home = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
	process.env.HOME = process.env.USERPROFILE = dir;
	t.after(() => {
		for (const [key, value] of Object.entries(home)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	const faux = fauxProvider({ provider: "authoring-faux", models: [{ id: "local" }] });
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey("authoring-faux", "local-fixture");

	// The real package manifest decides which extensions and skills this session gets.
	const settings = SettingsManager.inMemory({ packages: [root], retry: { enabled: false }, compaction: { enabled: false } }, { projectTrusted: false });
	const loader = new DefaultResourceLoader({ cwd: dir, agentDir, settingsManager: settings, noPromptTemplates: true, noContextFiles: true, noThemes: true });
	await loader.reload();
	const packaged = () => loader.getSkills().skills.filter((skill) => skill.name === "persona-authoring");
	assert.equal(packaged().length, 1, "package manifest exposes the skill");
	const [skill] = packaged();
	assert.equal(resolve(skill!.filePath), skillFile);
	assert.deepEqual(loader.getSkills().diagnostics, []);
	assert.deepEqual(loader.getExtensions().errors, []);
	assert.match(skill!.description, /persona/i);
	assert.match(skill!.description, /Italian/);
	assert.ok(skill!.description.length <= 300, "description stays short");

	const source = (await readFile(skillFile, "utf8")).replace(/\r\n/g, "\n");
	const body = source.slice(source.indexOf("\n---\n", 4) + 5);
	const bodyLines = body.split("\n").filter((line) => line.length > 30);
	const examples = [...body.matchAll(/^```markdown\n([\s\S]*?)\n```$/gm)];
	assert.equal(examples.length, 1, "one compact example");
	const example = `${examples[0]![1]}\n`;
	const parsed = parsePersona(example, "example");
	assert.ok(parsed?.isPersona, "the example is a supervisor, not a worker");

	const { session } = await createAgentSession({ cwd: dir, agentDir, model: faux.models[0]!, modelRuntime: runtime, settingsManager: settings, resourceLoader: loader, sessionManager: SessionManager.inMemory(dir), tools: ["read", "write"] });
	const requests: { system: string; all: string }[] = [];
	const record = (context: Context) => {
		const system = getCurrentSystemMessage(context.messages);
		assert.ok(system);
		requests.push({ system: getSystemMessageText(system), all: JSON.stringify(context.messages) });
	};
	const done = (context: Context) => { record(context); return fauxAssistantMessage("Done."); };
	try {
		await session.bindExtensions({ mode: "rpc" });
		await session.prompt("/persona off");

		faux.setResponses([
			(context) => { record(context); return fauxAssistantMessage(fauxToolCall("read", { path: skill!.filePath }), { stopReason: "toolUse" }); },
			done,
		]);
		await session.prompt("Mi serve una persona che controlli gli ordini e le spedizioni del magazzino.");
		assert.equal(requests.length, 2);
		assert.ok(requests[0]!.system.includes("<name>persona-authoring</name>"));
		assert.ok(requests[0]!.system.includes(skill!.description));
		for (const line of bodyLines) assert.ok(!requests[0]!.all.includes(JSON.stringify(line).slice(1, -1)), `ordinary discovery leaked: ${line}`);
		for (const line of bodyLines) assert.ok(requests[1]!.all.includes(JSON.stringify(line).slice(1, -1)), `on-demand read missed: ${line}`);

		// Relative references resolve inside the published package.
		const { files } = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { files: string[] };
		const published = (path: string) => files.some((entry) => path === entry || path.startsWith(`${entry}/`));
		assert.ok(published("skills/persona-authoring/SKILL.md"));
		const links = [...body.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)].map((match) => resolve(dirname(skillFile), match[1]!));
		assert.ok(links.length >= 3, "guide and profile references");
		for (const link of links) {
			assert.ok(existsSync(link), `missing reference ${link}`);
			assert.ok(published(relative(root, link).replaceAll("\\", "/")), `unpublished reference ${link}`);
		}

		// Preflight only the submitted draft. No activation or catalog write is implied.
		async function stage(path: string, content: string) {
			let receipt = "";
			faux.setResponses([
				fauxAssistantMessage(fauxToolCall("write", { path, content }), { stopReason: "toolUse" }),
				context => {
					const result = context.messages.findLast(m => m.role === "toolResult");
					assert.ok(result?.role === "toolResult" && !result.isError && result.toolName === "write");
					receipt = contentText(result.content);
					return done(context);
				},
			]);
			await session.prompt("Check the draft only.");
			assert.equal(await readFile(join(dir, path), "utf8"), content);
			assert.match(receipt, /Successfully wrote/);
			return receipt;
		}
		assert.doesNotMatch(await stage("notes.md", example), /Draft check:/);
		const broken = example.replace("persona: true", "persona: yes");
		assert.match(await stage("hold.persona.md", broken), /\[pi-persona\] Draft check:.*persona/i);
		assert.match(await stage("order-desk.persona.md", example), /\[pi-persona\] Draft check: no issues found/i);
		assert.ok(!requests.at(-1)!.system.includes(parsed.body.trim()), "staging alone does not select or install a draft");

		const catalog = join(agentDir, "persona", "agents");
		await mkdir(catalog, { recursive: true });
		// An existing display label is not the new supervisor's canonical name.
		await writeFile(join(catalog, "a-earlier.md"), `---\nname: a-earlier\nlabel: ${parsed.name}\npersona: true\n---\nEARLIER SUPERVISOR\n`);
		await session.prompt("/persona reload");
		const shadow = await stage("shadow.persona.md", example);

		await writeFile(join(catalog, `${parsed.name}.md`), example);
		const loaded = loadDefinitions([{ path: catalog, scope: "user" }]);
		assert.deepEqual(loaded.warnings, []);
		assert.deepEqual(loaded.personas.map((persona) => persona.name), ["a-earlier", parsed.name]);
		assert.deepEqual(loaded.agents, []);

		await session.prompt("/persona reload");
		const collision = await stage("existing.persona.md", example);
		assert.match(collision, /Draft check:/);
		assert.doesNotMatch(collision, /no issues found/);
		assert.match(collision, /name: already used/);
		assert.doesNotMatch(collision, /label: matches a different persona display label/, "a repeated name does not make its own label ambiguous");
		assert.equal(await readFile(join(catalog, `${parsed.name}.md`), "utf8"), example);
		await session.prompt(`/persona ${parsed.name}`);
		faux.setResponses([done]);
		await session.prompt("Reconcile these synthetic orders.");
		assert.ok(requests.at(-1)!.system.includes(parsed.body.trim()), "the exact name selects the example, not the earlier label");
		assert.ok(!requests.at(-1)!.system.includes("EARLIER SUPERVISOR"));
		assert.match(shadow, /Draft check:.*label/i, "warn before installing a name that will take precedence over a label");

		await session.reload();
		assert.equal(packaged().length, 1, "the skill survives a resource reload");
		assert.deepEqual(loader.getSkills().diagnostics, []);
		faux.setResponses([done]);
		await session.prompt("Check the orders again.");
		assert.ok(requests.at(-1)!.system.includes("<name>persona-authoring</name>"));
		assert.ok(requests.at(-1)!.system.includes(parsed.body.trim()), "selection is restored after reload");
	} finally {
		await session.abort();
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
		await runtime.dispose();
	}
});
