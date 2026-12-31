import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { tempDir } from "../../setup/temp-dir.ts";
import { fixToolDefaults, toolDiagnostics } from "../../../src/extension/doctor-tools.ts";
import { resolveToolPreferences, toolAdvisory } from "../../../src/extension/native-tools.ts";

const base = ["read", "bash", "edit", "write"];
const profile = {
	tools: [...base, "grep", "find", "ls", "codemode", "tool_search"].map(name => ({ name, sourceInfo: { source: "builtin" },
		exposure: ["codemode", "tool_search"].includes(name) ? "model-only" : "direct" })),
	active: [...base, "grep", "find", "ls"], defaultTools: undefined, platform: "linux", argv: ["node", "pi"], allows: () => true,
};

test("operator sees optional tool_search and the effect of codemode.only but neither is silently selected", () => {
	const advice = resolveToolPreferences({ ...profile, codemodeOnly: true });
	assert.deepEqual(advice.missingDefaults, ["codemode"]);
	assert.deepEqual(advice.proposal, ["+grep", "+find", "+ls", "+codemode"]);
	const report = toolDiagnostics(advice).join("\n");
	assert.match(report, /optional.*tool_search/i);
	assert.match(report, /codemode\.mode.*only/);
	const denied = resolveToolPreferences({ ...profile, allows: name => name !== "tool_search" });
	assert.doesNotMatch(toolDiagnostics(denied).join("\n"), /optional.*tool_search/i);
});

test("general-only advice is not attributed to the persona", () => {
	const advice = resolveToolPreferences({ ...profile, preferredTools: ["grep"] });
	assert.match(toolAdvisory(advice)!, /^native tools inactive\. Consider \+codemode/);
});

test("doctor preserves writable file permissions and never replaces an operator's read-only file", async () => {
	const dir = tempDir("doctor-mode-");
	const file = join(dir, "settings.json");
	const prior = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		const implicit = resolveToolPreferences(profile);
		let dialogs = 0;
		const ctx = { mode: "tui", hasUI: true, ui: { notify() {}, select: async (_: string, choices: string[]) => {
			dialogs++;
			return choices[1];
		} } } as unknown as ExtensionContext;
		writeFileSync(file, "{}");
		chmodSync(file, 0o444);
		await fixToolDefaults(ctx, () => implicit);
		assert.equal(dialogs, 0);
		assert.equal(readFileSync(file, "utf8"), "{}");
		assert.equal(statSync(file).mode & 0o222, 0);
		chmodSync(file, 0o640);
		const before = statSync(file);
		await fixToolDefaults(ctx, () => implicit);
		const after = statSync(file);
		assert.equal(dialogs, 1);
		assert.deepEqual([after.uid, after.gid, after.mode], [before.uid, before.gid, before.mode]);
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).defaultTools, implicit.proposal);
	} finally {
		chmodSync(file, 0o600);
		if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prior;
	}
});

test("doctor refuses unsafe inputs and stale consent, respects Pi's directory lock and can create a missing settings file", async () => {
	const dir = tempDir("doctor-edit-");
	const file = join(dir, "settings.json");
	const prior = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		const messages: string[] = [];
		let prompts = 0;
		const ctx = { mode: "tui", hasUI: true, ui: {
			select: async (title: string, choices: string[]) => { prompts++; messages.push(title); return choices[1]; },
			notify: (text: string) => messages.push(text),
		} } as unknown as ExtensionContext;
		const implicit = resolveToolPreferences({ ...profile, codemodeOnly: true });
		const explicit = resolveToolPreferences({ ...profile, defaultTools: ["+find"] });
		for (const raw of ["", "{invalid PRIVATE", "[]", '{"defaultTools":[]}', '{"defaultTools":["-grep"]}',
			'{"defaultTools":["-grep"], "default\\u0054ools":["+find"]}', '{"defaultTools":["+find"],"outer":{"defaultTools":[]}}',
			'{"defaultTools":["+find"],"private":"' + "x".repeat(1024 * 1024) + '"}', Buffer.from([0xff, 0x7b, 0x7d])]) {
			writeFileSync(file, raw);
			await fixToolDefaults(ctx, () => explicit);
			assert.ok(readFileSync(file).equals(Buffer.from(raw)));
		}
		assert.doesNotMatch(messages.join("\n"), /PRIVATE/);
		writeFileSync(file, "{}");
		linkSync(file, join(dir, "second.json"));
		await fixToolDefaults(ctx, () => implicit);
		assert.equal(prompts, 0);
		rmSync(file);
		mkdirSync(`${file}.lock`);
		await fixToolDefaults(ctx, () => implicit);
		assert.equal(prompts, 1);
		assert.equal(existsSync(file), false);
		assert.ok(existsSync(`${file}.lock`));
		rmSync(`${file}.lock`, { recursive: true });
		for (const stale of [undefined, explicit]) {
			let fresh = true;
			await fixToolDefaults(ctx, () => { if (!fresh) return stale; fresh = false; return implicit; });
			assert.equal(existsSync(file), false);
		}
		await fixToolDefaults(ctx, () => implicit);
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { defaultTools: implicit.proposal });
		assert.ok(messages.some(text => text.includes("codemode.mode") && text.includes(file)));
		assert.equal(existsSync(`${file}.lock`), false);
	} finally {
		if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prior;
	}
});
