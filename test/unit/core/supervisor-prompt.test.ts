import assert from "node:assert/strict";
import { test } from "node:test";

import {
	appendSupervisorPrompt,
	applySupervisorPrompt,
	personaPrompt,
	SUPERVISOR_SECTIONS,
	type SupervisorPromptTarget,
} from "../../../src/core/supervisor-prompt.ts";

/** Pi 1.9's own section names: core ones and the builtin codemode/mcp extensions'. */
const PI_SECTION_NAMES = ["preamble", "tools", "rules", "docs", "addendum", "project_context", "skills", "cwd", "codemode", "mcp_servers"];

test("every supervisor section name is valid for Pi, unique, and clear of Pi's own sections", () => {
	assert.equal(new Set(SUPERVISOR_SECTIONS).size, SUPERVISOR_SECTIONS.length);
	for (const name of SUPERVISOR_SECTIONS) {
		assert.match(name, /^[a-z][a-z0-9_-]*$/, name);
		assert.ok(!PI_SECTION_NAMES.includes(name), `${name} would overwrite a Pi section`);
	}
});

test("a persona body is a section by default and the prompt opening only in replace mode", () => {
	assert.deepEqual(personaPrompt({ body: " Be terse. " }), { persona: "Be terse." });
	assert.deepEqual(personaPrompt({ systemPromptMode: "append", body: "Be terse." }), { persona: "Be terse." });
	assert.deepEqual(personaPrompt({ systemPromptMode: "replace", body: "You are Ada." }), { opening: "You are Ada." });
	// Blank bodies and no persona leave Pi's prompt standing — never an empty prompt.
	assert.deepEqual(personaPrompt({ systemPromptMode: "replace", body: " \n" }), {});
	assert.deepEqual(personaPrompt(undefined), {});
});

test("sections land in canonical order after earlier handlers' sections, blank ones omitted", () => {
	const target: SupervisorPromptTarget = { sections: { other_extension: "theirs" } };
	applySupervisorPrompt(target, {
		sections: { persona_delegation: "roster", persona_clock: "  ", persona: "body", persona_runtime: "rules" },
	});
	assert.deepEqual(Object.keys(target.sections), ["other_extension", "persona", "persona_runtime", "persona_delegation"]);
	assert.equal(target.sections.persona_delegation, "roster");
	assert.equal("customPrompt" in target, false, "no opening, so Pi's default preamble stays");
});

test("a replace opening becomes Pi's customPrompt", () => {
	const target: SupervisorPromptTarget = { sections: {} };
	applySupervisorPrompt(target, { opening: "You are Ada.", sections: { persona_runtime: "rules" } });
	assert.equal(target.customPrompt, "You are Ada.");
	assert.deepEqual(target.sections, { persona_runtime: "rules" });
});

test("a prompt forced earlier gets the same sections appended in Pi's rendering", () => {
	assert.equal(
		appendSupervisorPrompt("FORCED", { opening: "You are Ada.", sections: { persona_runtime: "rules", persona_exocom: "" } }),
		"FORCED\n\n<persona>\nYou are Ada.\n</persona>\n\n<persona_runtime>\nrules\n</persona_runtime>",
	);
	assert.equal(appendSupervisorPrompt("FORCED", { sections: {} }), "FORCED");
});
