import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../setup/temp-dir.ts";

test("real Pi --agent-dir selects the Persona data directory despite an exported alias", () => {
	const cwd = tempDir("pi-persona-cli-workspace-");
	const launchProfile = tempDir("pi-persona-cli-env-profile-");
	const selectedProfile = tempDir("pi-persona-cli-selected-profile-");
	const alias = tempDir("pi-persona-cli-alias-");
	const cli = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "cli.js");
	const provider = fileURLToPath(new URL("../fixtures/selected-skills-provider.mjs", import.meta.url));
	const extension = fileURLToPath(new URL("../../src/extension.ts", import.meta.url));
	const output = execFileSync(process.execPath, [
		cli, "--offline", "--no-approve", "--no-session", "--agent-dir", relative(cwd, selectedProfile),
		"-e", provider, "-e", extension, "--model", "skill-child-test/local", "-p", "Profile isolation test",
	], {
		cwd,
		env: {
			...process.env,
			PI_AGENT_DIR: alias,
			PI_CODING_AGENT_DIR: launchProfile,
			PI_PERSONA_SEED: "on",
			SELECTED_SKILLS_RECEIPT: join(cwd, "receipt.jsonl"),
		},
		encoding: "utf8",
		timeout: 25_000,
	});
	assert.match(output, /selected-skills-child-ok/);
	assert.ok(existsSync(join(selectedProfile, "persona", "agents", "dev.md")), "the explicit Pi profile receives Persona data");
	assert.equal(existsSync(join(alias, "persona")), false, "Persona must not write to the alias profile");
	assert.equal(existsSync(join(launchProfile, "persona")), false, "the CLI profile overrides the inherited Pi profile");
});
