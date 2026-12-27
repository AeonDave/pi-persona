import assert from "node:assert/strict";
import { test } from "node:test";
import { mutationNotice } from "../../../src/core/codemode-feedback.ts";

test("successful mutations and failed probes need no extra receipt", () => {
	for (const details of [undefined, {}, { calls: null }, { calls: [null, {}, { name: "bash", status: "error" },
		{ name: "read", status: "cancelled" }, { name: "edit", status: "ok" }, { name: "write", status: "ok" }] }]) {
		assert.equal(mutationNotice(details), undefined);
	}
});

test("issues count only mutations, disambiguate cancellation and never echo nested data", () => {
	const edit = { name: "edit", status: "error", args: "PRIVATE", error: "PRIVATE" };
	const calls = [{ name: "read", status: "ok" }, { name: "edit", status: "ok" }, edit,
		{ name: "write", status: "cancelled" }, ...Array.from({ length: 1_000 }, () => edit)];
	const note = mutationNotice({ calls });
	assert.ok(note && note.length < 200);
	assert.match(note, /1-based.*1003 total/);
	assert.match(note, /#2 edit error, #3 write cancelled, #4 edit error, #5 edit error, \+998 more/);
	assert.doesNotMatch(note, /PRIVATE/);
});
