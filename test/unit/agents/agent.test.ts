import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { parseAgent } from "../../../src/agents/agent.ts";

const SCOUT = `---
name: scout
description: Fast read-only explorer
model: anthropic/claude-x
thinking: low
tools: read, grep, find
---
You are scout. Explore and report.`;

test("parseAgent reads frontmatter and uses the body as the system prompt", () => {
	const a = parseAgent(SCOUT, "/a/scout.md");
	assert.ok(a);
	assert.equal(a.name, "scout");
	assert.equal(a.description, "Fast read-only explorer");
	assert.equal(a.model, "anthropic/claude-x");
	assert.equal(a.thinking, "low");
	assert.deepEqual(a.tools, ["read", "grep", "find"]);
	assert.equal(a.systemPrompt, "You are scout. Explore and report.");
	assert.equal(a.source, "/a/scout.md");
});

test("an agent carries no systemPromptMode — both engines APPEND, so there is no mode to pick", () => {
	// The field used to be parsed and read by nothing, and its `replace` default described
	// behavior agents have never had (child: `--append-system-prompt`; inproc: appendSystemPrompt).
	// Pinned so it can't come back as a second, silently-ignored knob.
	const a = parseAgent("---\nname: s\nsystemPromptMode: replace\n---\nbody", "/s");
	assert.ok(a);
	assert.ok(!("systemPromptMode" in a), "a mode nothing honours must not appear on the parsed agent");
});

test("parseAgent accepts tools written as an inline list", () => {
	const a = parseAgent("---\nname: x\ntools: [read, web_search]\n---\nbody", "/s");
	assert.deepEqual(a?.tools, ["read", "web_search"]);
});

test("parseAgent preserves an explicit empty tool allowlist as deny-all", () => {
	const a = parseAgent("---\nname: locked\ntools: []\n---\nbody", "/s");
	assert.deepEqual(a?.tools, [], "undefined means session defaults; [] must remain an explicit no-tools grant");
});

test("parseAgent preserves a tools deny block instead of silently granting the session default", () => {
	const a = parseAgent("---\nname: research\ntools:\n  deny: [edit]\n---\nbody", "/s");
	assert.deepEqual(a?.excludeTools, ["edit"]);
	assert.equal(a?.tools, undefined);
});

test("parseAgent preserves both allow and deny tool lists", () => {
	const a = parseAgent("---\nname: bounded\ntools:\n  allow: [read, grep, edit]\n  deny: [edit]\n---\nbody", "/s");
	assert.deepEqual(a?.tools, ["read", "grep", "edit"]);
	assert.deepEqual(a?.excludeTools, ["edit"]);
});

test("the bundled research worker really denies edit at runtime", () => {
	const source = new URL("../../../agents/research.md", import.meta.url);
	const agent = parseAgent(readFileSync(source, "utf8"), source.pathname);
	assert.deepEqual(agent?.excludeTools, ["edit"]);
});

test("parseAgent reads isolation: worktree (else undefined)", () => {
	assert.equal(parseAgent("---\nname: s\nisolation: worktree\n---\nbody", "/s")?.isolation, "worktree");
	assert.equal(parseAgent("---\nname: s\n---\nbody", "/s")?.isolation, undefined);
	assert.equal(parseAgent("---\nname: s\nisolation: none\n---\nbody", "/s")?.isolation, undefined, "none ⇒ unset");
});

test("parseAgent ignores the retired spine key instead of rejecting the definition", () => {
	const agent = parseAgent("---\nname: s\nspine: false\n---\nbody", "/s");
	assert.equal(agent?.name, "s");
	assert.equal(agent?.systemPrompt, "body");
	assert.equal(Object.hasOwn(agent ?? {}, "spine"), false);
});

test("parseAgent reads mcp: true (else undefined)", () => {
	assert.equal(parseAgent("---\nname: s\nmcp: true\n---\nbody", "/s")?.mcp, true);
	assert.equal(parseAgent("---\nname: s\n---\nbody", "/s")?.mcp, undefined);
	assert.equal(parseAgent("---\nname: s\nmcp: false\n---\nbody", "/s")?.mcp, undefined, "false ⇒ unset");
});

test("parseAgent rejects malformed explicit thinking rather than inheriting", () => {
	for (const value of ["ultra", "7", "true", "null", "''", "[high]"]) {
		assert.throws(() => parseAgent(`---\nname: worker\nthinking: ${value}\n---\nbody`, "worker.md"), /thinking.*off.*xhigh.*max/);
	}
});

test("parseAgent returns null when name is missing", () => {
	assert.equal(parseAgent("---\ndescription: no name\n---\nbody", "/s"), null);
});

test("parseAgent leaves optional fields undefined when absent", () => {
	const a = parseAgent("---\nname: bare\n---\nJust a prompt.", "/s");
	assert.equal(a?.model, undefined);
	assert.equal(a?.tools, undefined);
	assert.equal(a?.excludeTools, undefined);
	assert.equal(a?.systemPrompt, "Just a prompt.");
});

test("parseAgent reads a core's declared verticalization, and tolerates its absence", () => {
	const withPurpose = parseAgent(
		["---", "name: melchior", "description: MAGI core", "purpose: Driver", "---", "body"].join("\n"),
		"/a/melchior.md",
	);
	assert.equal(withPurpose?.purpose, "Driver");

	// An agent that declares no lens is ordinary — the label just omits it.
	const without = parseAgent(["---", "name: scout", "---", "body"].join("\n"), "/a/scout.md");
	assert.equal(without?.purpose, undefined);

	// Whitespace-only is not a purpose.
	const blank = parseAgent(["---", "name: scout", "purpose: '   '", "---", "body"].join("\n"), "/a/scout.md");
	assert.equal(blank?.purpose, undefined);
});

test("the shipped MAGI cores each declare their verticalization", () => {
	// The council's whole readability rests on these three: a roster of names says nothing about
	// which lens argued what, and the tree/picker both render this field.
	const dir = new URL("../../../agents/", import.meta.url);
	for (const [file, purpose] of [["melchior.md", "Driver"], ["balthasar.md", "Regulator"], ["casper.md", "Synthesizer"]] as const) {
		const parsed = parseAgent(readFileSync(new URL(file, dir), "utf8"), file);
		assert.equal(parsed?.purpose, purpose, `${file} must declare purpose: ${purpose}`);
	}
});

test("parseAgent reads writeSet from an inline list, bare or quoted", () => {
	assert.deepEqual(parseAgent("---\nname: r\nwriteSet: [.research/]\n---\nbody", "/s")?.writeSet, [".research/"]);
	assert.deepEqual(parseAgent('---\nname: r\nwriteSet: [".research/", "docs/notes.md"]\n---\nbody', "/s")?.writeSet, [".research/", "docs/notes.md"]);
	assert.deepEqual(parseAgent("---\nname: r\nwriteSet:\n  - .research/\n  - out\n---\nbody", "/s")?.writeSet, [".research/", "out"], "a block list reads the same");
});

test("parseAgent reads a single-string writeSet as a one-element list", () => {
	assert.deepEqual(parseAgent("---\nname: r\nwriteSet: .research/\n---\nbody", "/s")?.writeSet, [".research/"]);
	assert.deepEqual(parseAgent('---\nname: r\nwriteSet: "out, dir/"\n---\nbody', "/s")?.writeSet, ["out, dir/"], "a scalar is ONE path, never comma-split");
});

test("parseAgent trims writeSet paths and keeps only repository-relative ones", () => {
	assert.deepEqual(parseAgent('---\nname: r\nwriteSet: ["  .research/  ", "src/a.ts"]\n---\nbody', "/s")?.writeSet, [".research/", "src/a.ts"]);
	// Absolute, escaping and Windows-absolute paths are dropped; the valid sibling survives.
	assert.deepEqual(
		parseAgent('---\nname: r\nwriteSet: ["/etc", "../outside", "C:\\\\x", ".research/"]\n---\nbody', "/s")?.writeSet,
		[".research/"],
	);
});

test("parseAgent omits writeSet when nothing valid remains, or when it is not declared", () => {
	assert.equal(parseAgent('---\nname: r\nwriteSet: ["/abs", "../up"]\n---\nbody', "/s")?.writeSet, undefined, "all-invalid ⇒ no field at all");
	assert.equal(parseAgent("---\nname: r\nwriteSet: /abs\n---\nbody", "/s")?.writeSet, undefined);
	assert.equal(parseAgent("---\nname: r\nwriteSet: []\n---\nbody", "/s")?.writeSet, undefined, "empty list ⇒ undeclared");
	assert.equal(parseAgent("---\nname: r\nwriteSet: '   '\n---\nbody", "/s")?.writeSet, undefined);
	assert.equal(parseAgent("---\nname: r\nwriteSet: 7\n---\nbody", "/s")?.writeSet, undefined, "a non-string scalar is not a path");
	assert.equal(parseAgent("---\nname: r\n---\nbody", "/s")?.writeSet, undefined, "absent ⇒ undefined");
});

test("bundled workers do not substitute a near-name skill for a missing requirement", () => {
	for (const name of ["architect", "operator", "research", "reviewer", "scout"]) {
		const source = new URL(`../../../agents/${name}.md`, import.meta.url);
		const prompt = parseAgent(readFileSync(source, "utf8"), source.pathname)!.systemPrompt;
		assert.doesNotMatch(prompt, /missing: the nearest|nearest affine/i, name);
		assert.match(prompt, /report (?:any )?missing required skills/i, name);
		assert.match(prompt, /description.*(?:task|artifact|review|question|change)/i, name);
	}
});

test("the bundled research worker declares .research/ as the area it alone writes", () => {
	// Read-only in intent but write+bash-capable in grant: without a declared area, a persona that
	// requires disjoint ownership would see an unknown writer and refuse every parallel batch.
	const source = new URL("../../../agents/research.md", import.meta.url);
	const agent = parseAgent(readFileSync(source, "utf8"), source.pathname);
	assert.deepEqual(agent?.writeSet, [".research/"]);
});

test("an agent name is sanitized at the parse edge; ordinary names are untouched", () => {
	const ESC = String.fromCharCode(27);
	const named = (raw: string) => parseAgent(["---", `name: ${raw}`, "---", "body"].join("\n"), "/a/x.md");
	assert.equal(named("code-reviewer")?.name, "code-reviewer");
	assert.equal(named("Écrivain 2")?.name, "Écrivain 2");
	const escaped = named(`"${ESC}[31mred${ESC}]0;title\u0007"`)?.name;
	assert.ok(escaped !== undefined && !escaped.includes(ESC) && !escaped.includes("\u0007"), `got ${JSON.stringify(escaped)}`);
	assert.equal(named(`"${ESC}[31m"`), null, "a name made only of control characters is no name");
});
