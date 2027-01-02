import assert from "node:assert/strict";
import { test } from "node:test";
import { withSkillSearch } from "../../../src/engine/session-tools.ts";

test("a worker that Pi shows the skill list to may also search it", () => {
	assert.deepEqual(withSkillSearch(["read", "grep"], undefined, undefined), ["read", "grep", "skill_search"]);
	assert.deepEqual(withSkillSearch(["bash"], undefined, undefined), ["bash", "skill_search"], "Pi lists skills to a bash-only worker too");
	assert.deepEqual(withSkillSearch(["read", "bash"], ["bash"], undefined), ["read", "bash", "skill_search"], "one usable reader is enough");
	assert.deepEqual(withSkillSearch(["re*"], undefined, undefined), ["re*", "skill_search"], "a pattern can grant the reader");
	assert.deepEqual(withSkillSearch(["*"], undefined, undefined), ["*"], "a pattern can already grant the search");
	assert.deepEqual(withSkillSearch(["skill_search", "read"], undefined, undefined), ["skill_search", "read"], "an explicit grant is kept as written");
});

test("skill search is not added where Pi shows no skill list", () => {
	assert.equal(withSkillSearch(undefined, undefined, undefined), undefined, "the session defaults already include it");
	assert.deepEqual(withSkillSearch([], undefined, undefined), []);
	assert.deepEqual(withSkillSearch(["grep", "find"], undefined, undefined), ["grep", "find"], "no way to open a skill, no list");
	assert.deepEqual(withSkillSearch(["read"], ["read"], undefined), ["read"], "an excluded reader leaves the worker with no tool at all");
	assert.deepEqual(withSkillSearch(["read", "bash"], ["re*", "bash"], undefined), ["read", "bash"]);
	assert.deepEqual(withSkillSearch(["read"], undefined, ["tdd"]), ["read"], "assigned skills replace the list");
	assert.deepEqual(withSkillSearch(["read"], undefined, []), ["read", "skill_search"]);
});

test("an exclusion wins over the added grant", () => {
	assert.deepEqual(withSkillSearch(["read"], ["skill_search"], undefined), ["read"]);
	assert.deepEqual(withSkillSearch(["read"], ["skill_*"], undefined), ["read"]);
});
