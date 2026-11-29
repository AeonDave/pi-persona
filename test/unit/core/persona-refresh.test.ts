import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { migratePristineSeededDefaults } from "../../../src/core/seed.ts";
import { parsePersona } from "../../../src/persona/persona.ts";
import { tempDir } from "../../setup/temp-dir.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES = path.join(ROOT, "test", "fixtures", "personas-1.13.4");
const PERSONAS = ["dev", "planner", "researcher", "swarm", "audit"] as const;

for (const name of PERSONAS) {
	test(`the ${name} experience refresh upgrades the pristine 1.13.4 seed and preserves custom edits`, () => {
		const user = tempDir(`pi-persona-${name}-refresh-`);
		fs.mkdirSync(path.join(user, "agents"));
		const target = path.join(user, "agents", `${name}.md`);
		const original = fs.readFileSync(path.join(FIXTURES, `${name}.md`));
		fs.writeFileSync(target, original);
		const first = migratePristineSeededDefaults(ROOT, user);
		assert.deepEqual(first.migrated, [target]);
		assert.deepEqual(first.warnings, []);
		assert.deepEqual(fs.readFileSync(target), fs.readFileSync(path.join(ROOT, "personas", `${name}.md`)));
		assert.deepEqual(migratePristineSeededDefaults(ROOT, user).migrated, [], "already refreshed seeds stay untouched");

		const customized = Buffer.concat([original, Buffer.from("\nMy own collaboration conventions.\n")]);
		fs.writeFileSync(target, customized);
		assert.deepEqual(migratePristineSeededDefaults(ROOT, user).migrated, [], "a user edit excludes the seed from automatic refresh");
		assert.deepEqual(fs.readFileSync(target), customized);
	});

	test(`the ${name} experience refresh preserves its declared capabilities and orchestration`, () => {
		const old = parsePersona(fs.readFileSync(path.join(FIXTURES, `${name}.md`), "utf8"), "before");
		const current = parsePersona(fs.readFileSync(path.join(ROOT, "personas", `${name}.md`), "utf8"), "after");
		assert.ok(old);
		assert.ok(current);
		const behavior = (persona: NonNullable<typeof old>) => {
			const { body: _body, description: _description, preferredTools: _preferredTools, source: _source, ...contract } = persona;
			return contract;
		};
		const expected = behavior(old);
		// Pin the intended differences from the older seed as well as the contracts that survive migration.
		if (name === "swarm") {
			expected.council = { ...expected.council, params: { ownership: "declare" } };
			expected.delegation = { requireBrief: true, requireDisjointWrites: true };
		}
		// Planner keeps its planning method, but the user's policy-ownership change removes its
		// identity-based edit veto. Platform/session permissions remain independently authoritative.
		if (name === "planner") {
			expected.council = { strategy: "critic-loop", roster: "design", params: { rounds: 2 } };
			delete expected.tools;
		}
		if (name === "planner" || name === "researcher") expected.delegation = { preferDirect: true };
		if (name === "audit") {
			expected.delegation = { requireBrief: true };
			expected.council = { ...expected.council, params: { synthesizer: "reviewer" } };
		}
		assert.deepEqual(behavior(current), expected);
	});
}

test("only a pristine seeded Verify is retired; an edited profile survives reload", () => {
	const user = tempDir("pi-persona-verify-retirement-");
	fs.mkdirSync(path.join(user, "agents"));
	const target = path.join(user, "agents", "verify.md");
	const previous = fs.readFileSync(path.join(FIXTURES, "verify.md"), "utf8").replaceAll("\r\n", "\n");
	for (const eol of ["\n", "\r\n"]) {
		fs.writeFileSync(target, previous.replaceAll("\n", eol));
		const result = migratePristineSeededDefaults(ROOT, user);
		assert.deepEqual(result.retired, [target]);
		assert.deepEqual(result.warnings, []);
		assert.equal(fs.existsSync(target), false);
		assert.deepEqual(migratePristineSeededDefaults(ROOT, user).retired, []);
	}
	const custom = previous.replace("Verify", "Local");
	fs.writeFileSync(target, custom);
	assert.deepEqual(migratePristineSeededDefaults(ROOT, user).retired, []);
	assert.equal(fs.readFileSync(target, "utf8"), custom);
});

test("persona refresh recognizes a pristine CRLF checkout variant", () => {
	const user = tempDir("pi-persona-crlf-refresh-");
	fs.mkdirSync(path.join(user, "agents"));
	const target = path.join(user, "agents", "dev.md");
	const lf = fs.readFileSync(path.join(FIXTURES, "dev.md"), "utf8");
	fs.writeFileSync(target, lf.replace(/\n/g, "\r\n"), "utf8");

	const result = migratePristineSeededDefaults(ROOT, user);
	assert.deepEqual(result.migrated, [target]);
	assert.deepEqual(result.warnings, []);
});
