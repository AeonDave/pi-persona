import { test } from "node:test";
import assert from "node:assert/strict";

import {
	CALL_SIGN_PROMPT,
	exocomSelfStatusLabel,
	exocomSelfWidgetLabel,
	inventedExocomNameHint,
} from "../../../src/core/naming.ts";

test("worker names are invented for the assignment, without a catalog or separate call", () => {
	assert.match(CALL_SIGN_PROMPT, /invent.*distinct.*task/i);
	assert.match(CALL_SIGN_PROMPT, /<call-sign>-<purpose>/);
	assert.match(CALL_SIGN_PROMPT, /tasks\[\]/);
	assert.doesNotMatch(CALL_SIGN_PROMPT, /mood|joke|weather|orion|hermes|vega|atlas|unnamed/i);
});

test("a top-level Exocom identity is task-derived", () => {
	assert.match(inventedExocomNameHint(), /current task/i);
	assert.match(inventedExocomNameHint(), /no built-in list or catalog/i);
	assert.doesNotMatch(inventedExocomNameHint(), /mood|joke|snack|weather|place|song/i);
});

test("local UI never presents the placeholder as a chosen identity", () => {
	assert.equal(exocomSelfStatusLabel("unnamed"), "unnamed");
	assert.equal(exocomSelfStatusLabel("pi-a1b2c3d4"), "pi-a1b2c3d4");
	assert.equal(exocomSelfStatusLabel(""), "unnamed");
	assert.equal(exocomSelfStatusLabel("  "), "unnamed");
	assert.equal(exocomSelfWidgetLabel("unnamed"), "unnamed (you)");
	assert.equal(exocomSelfWidgetLabel("pi-a1b2c3d4"), "pi-a1b2c3d4 (you)");
	assert.equal(exocomSelfWidgetLabel("kiln"), "kiln (you)");
});
