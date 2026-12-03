import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
	CONFIG_DIR_NAME, createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices,
	ModelRuntime, ProjectTrustStore, SessionManager, SettingsManager, type AgentSession, type AgentSessionRuntime, type DefaultProjectTrust,
	type ProjectTrustContext,
} from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { tempDir } from "../setup/temp-dir.ts";

// Pi's CLI calls this resolver before exposing project settings. It is shipped in the SDK
// distribution but has no public package export. Exercise that decision only in this test.
const trustModule = new URL("./core/project-trust.js", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { resolveProjectTrusted } = await import(trustModule.href) as {
	resolveProjectTrusted(options: { cwd: string; trustStore: ProjectTrustStore; trustOverride?: boolean;
		defaultProjectTrust: DefaultProjectTrust; projectTrustContext: ProjectTrustContext }): Promise<boolean>;
};

interface Scenario {
	policy?: DefaultProjectTrust;
	approve?: boolean;
	globalNative?: string;
	flag?: string;
}

async function fixture(t: TestContext, options: Scenario) {
	const root = tempDir("project-persona-sdk-");
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	const projectDir = join(cwd, CONFIG_DIR_NAME);
	const userAgents = join(agentDir, "persona", "agents");
	await mkdir(projectDir, { recursive: true });
	await mkdir(userAgents, { recursive: true });
	const profile = join(agentDir, "persona", "settings.json");
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let runtime: AgentSessionRuntime | undefined;
	t.after(async () => {
		try { await runtime?.dispose(); } finally {
			if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previous;
		}
	});
	const profileText = JSON.stringify({ version: 1, preferences: { defaultPersona: "profile", persist: false }, personas: {}, lastPersona: "last" });
	await writeFile(profile, profileText);
	const putProject = (name: string) => writeFile(join(projectDir, "settings.json"), JSON.stringify({ piPersona: { defaultPersona: name } }));
	await putProject("dev");
	await writeFile(join(agentDir, "settings.json"), JSON.stringify({
		defaultProjectTrust: options.policy ?? "ask",
		...(options.globalNative ? { piPersona: { defaultPersona: options.globalNative } } : {}),
	}));
	const definition = (name: string, marker: string) => `---\nname: ${name}\npersona: true\n---\nFixture selection [${marker}].\n`;
	for (const name of ["dev", "profile", "global", "next", "cli", "last"]) {
		await writeFile(join(userAgents, name + ".md"), definition(name, name));
	}
	if (options.globalNative) {
		await mkdir(join(projectDir, "agents"));
		await writeFile(join(projectDir, "agents", "global.md"), definition("global", "project shadow"));
	}
	const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
		modelsStorePath: join(agentDir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	const trustStore = new ProjectTrustStore(agentDir);
	const unexpectedDialog = async (): Promise<never> => { throw new Error("Unexpected headless trust dialog"); };
	const owner = await createAgentSessionRuntime(async (sessionOptions) => {
		const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
		const trusted = await resolveProjectTrusted({ cwd, trustStore, defaultProjectTrust: settingsManager.getDefaultProjectTrust(),
			...(options.approve !== undefined ? { trustOverride: options.approve } : {}),
			projectTrustContext: { cwd, mode: "print", hasUI: false,
				ui: { select: unexpectedDialog, confirm: unexpectedDialog, input: unexpectedDialog, notify() {} } },
		});
		settingsManager.setProjectTrusted(trusted);
		const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime, settingsManager,
			...(options.flag ? { extensionFlagValues: new Map([["persona", options.flag]]) } : {}),
			resourceLoaderOptions: { noExtensions: true, noSkills: true, noContextFiles: true,
				noPromptTemplates: true, noThemes: true, extensionFactories: [piPersona] },
		});
		const result = await createAgentSessionFromServices({ ...sessionOptions, services, tools: [] });
		return { ...result, services, diagnostics: services.diagnostics };
	}, { cwd, agentDir, sessionManager: SessionManager.inMemory(cwd) });
	const errors: string[] = [];
	runtime = owner;
	const bind = (session: AgentSession) => session.bindExtensions({ mode: "print", onError: (error) => errors.push(error.error) });
	owner.setRebindSession(bind);
	t.after(async () => {
		assert.deepEqual(errors, []);
		assert.equal(await readFile(profile, "utf8"), profileText, "startup and /new preserve the Persona profile");
	});
	await bind(owner.session);
	async function selected() {
		const { systemPromptOptions } = await owner.session.extensionRunner.emitBeforeAgentStart(
			{ messageType: "user", prompt: "Check selection." }, { cwd },
		);
		return systemPromptOptions.forceSystemPrompt?.match(/Fixture selection \[([^\]]+)\]/)?.[1];
	}
	return { owner, selected, putProject };
}

for (const policy of ["ask", "never"] as const) {
	test(`headless Pi project trust '${policy}' keeps the Persona profile default`, async (t) => {
		const { owner, selected } = await fixture(t, { policy });
		assert.equal(owner.services.settingsManager.isProjectTrusted(), false);
		assert.equal(await selected(), "profile");
	});
}

test("native approval selects the project's default and /new reads its updated settings", async (t) => {
	const { owner, selected, putProject } = await fixture(t, { policy: "never", approve: true });
	assert.equal(owner.services.settingsManager.isProjectTrusted(), true);
	assert.equal(await selected(), "dev");
	await putProject("next");
	assert.equal(await selected(), "dev");
	assert.deepEqual(await owner.newSession(), { cancelled: false });
	assert.equal(await selected(), "next");
});

test("an explicit persona flag wins over an approved project default", async (t) => {
	const { selected } = await fixture(t, { approve: true, flag: "cli" });
	assert.equal(await selected(), "cli");
});

test("declining a project preserves the globally selected persona's own definition", async (t) => {
	const { owner, selected } = await fixture(t, { policy: "always", approve: false, globalNative: "global" });
	assert.equal(owner.services.settingsManager.isProjectTrusted(), false);
	assert.equal(await selected(), "global");
});
