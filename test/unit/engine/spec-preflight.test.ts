import { test } from "node:test";
import assert from "node:assert/strict";

import { installedHint, toolSelectorsFailure, unknownAgentFailure, unknownContractFailure } from "../../../src/engine/spec-preflight.ts";

test("installedHint is empty when nothing is installed", () => {
	assert.equal(installedHint("agents", []), "");
});

test("installedHint lists names and caps the list at 12 with an ellipsis", () => {
	assert.equal(installedHint("contracts", ["default", "finding"]), " — installed contracts: default, finding");
	const many = Array.from({ length: 13 }, (_, i) => `c${i}`);
	const hint = installedHint("contracts", many);
	assert.match(hint, /c11, …$/);
	assert.equal(/c12/.test(hint), false);
});

test("unknownAgentFailure keeps the bare message without a registry and appends the hint with one", () => {
	const bare = unknownAgentFailure("nope", []);
	assert.equal(bare.ok, false);
	assert.equal(bare.failureKind, "unknown-agent");
	assert.equal(bare.error, "[nope] unknown agent (not found in registry)");
	assert.equal(bare.output, "");
	const hinted = unknownAgentFailure("nope", ["scout", "operator"]);
	assert.equal(hinted.error, "[nope] unknown agent (not found in registry) — installed agents: scout, operator");
});

test("unknownContractFailure names the installed contracts so the caller can self-correct", () => {
	const r = unknownContractFailure("operator", "Report con stacktrace", ["default", "finding"]);
	assert.equal(r.ok, false);
	assert.equal(r.failureKind, "contract");
	assert.equal(r.agent, "operator");
	assert.equal(r.error, '[operator] output contract "Report con stacktrace" not found — installed contracts: default, finding');
});

test("worker tool preflight rejects Pi +/− selectors but preserves normal allowlists and empty grants", () => {
	assert.equal(toolSelectorsFailure("operator", undefined), undefined);
	assert.equal(toolSelectorsFailure("operator", []), undefined);
	assert.equal(toolSelectorsFailure("operator", ["read", "mcp_*", "grep*"]), undefined);

	for (const selector of ["-bash", "+edit", "  -bash "]) {
		const result = toolSelectorsFailure("operator", ["read", selector]);
		assert.equal(result?.ok, false);
		assert.equal(result?.failureKind, "contract");
		assert.match(result?.error ?? "", /unsupported tool modifier/);
		assert.match(result?.error ?? "", /excludeTools/);
	}
});

test("allow and deny entries must survive serialization to Pi CLI selectors", () => {
	for (const entry of ["read,grep", " ls", "ls ", "", "\0"]) {
		assert.equal(toolSelectorsFailure("scout", [entry])?.failureKind, "contract");
		assert.equal(toolSelectorsFailure("scout", undefined, [entry])?.failureKind, "contract");
	}
});
