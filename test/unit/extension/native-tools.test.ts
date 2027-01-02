import test from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activateNativeTools, cliToolLoadoutIsExplicit, isWorkspaceReader, nativeToolNames, nativeToolsForHostDefaults, withNativeToolDefaults } from "../../../src/engine/native-tools.ts";
import { resolveToolPreferences } from "../../../src/extension/tool-advice.ts";

const activeBase = ["read", "bash", "edit", "write", "codemode"];
const advisoryProfile = {
	defaultTools: ["+codemode"],
	tools: [...activeBase, "grep", "find", "ls", "powershell"].map(name => ({ name, sourceInfo: { source: "builtin" } })),
	active: activeBase, platform: "win32", argv: ["node", "pi"], allows: (_name: string) => true,
};

const missingNativeToolDefaults = (options: Parameters<typeof resolveToolPreferences>[0]) =>
	resolveToolPreferences(options).missingDefaults;

test("workspace readers require a known implementation, not just a familiar name", () => {
	const own = "/package/persona/extension.ts";
	const builtin = (name: string) => ({ name, sourceInfo: { source: "builtin" } });
	for (const name of ["read", "find", "grep", "ls"]) {
		assert.equal(isWorkspaceReader(builtin(name), own), true);
		assert.equal(isWorkspaceReader({ name, sourceInfo: { source: "extension", path: own } }, own), false);
	}
	for (const name of ["bash", "powershell", "unrecognized", "code_outline"]) {
		assert.equal(isWorkspaceReader(builtin(name), own), false);
	}
	const outline = { name: "code_outline", sourceInfo: { source: "extension", path: own } };
	assert.equal(isWorkspaceReader(outline, own), true);
	assert.equal(isWorkspaceReader(outline, undefined), false);
	assert.equal(isWorkspaceReader(outline, "/another/extension.ts"), false);
});

test("persona preferences report active selections and recommend only eligible inactive tools in declared order", () => {
	const ownExtensionPath = "/package/pi-persona/src/extension.ts";
	const tools = [...advisoryProfile.tools,
		{ name: "code_outline", sourceInfo: { source: "extension", path: ownExtensionPath } },
		{ name: "project_index", exposure: "direct", sourceInfo: { source: "sdk" } },
		...["hidden", "deferred", "codemode", "model-only"].map(exposure =>
			({ name: `tool_${exposure}`, exposure, sourceInfo: { source: "extension" } })),
	];
	const options = { ...advisoryProfile,
		tools: [...tools, { name: "mcp__local__scan", sourceInfo: { source: "extension" } }], ownExtensionPath,
		preferredTools: ["project_index", "find", "read", "code_outline", "uninstalled", "tool_deferred", "tool_hidden", "tool_codemode", "tool_model-only", "mcp__local__scan"] };
	const combined = resolveToolPreferences(options);
	assert.deepEqual(combined.applicablePreferences, options.preferredTools);
	assert.deepEqual(combined.active, ["read", "codemode"]);
	assert.deepEqual(combined.missingDefaults, ["project_index", "find", "code_outline", "grep", "ls", "powershell"]);
	assert.deepEqual(combined.indirect, ["tool_deferred", "tool_codemode"]);
	assert.deepEqual(combined.unavailable, ["uninstalled", "tool_hidden"]);
	assert.deepEqual(combined.proposal, ["+codemode", "+find", "+grep", "+ls", "+powershell"]);
	assert.deepEqual(resolveToolPreferences({ ...options, preferredTools: [] }).missingDefaults, []);
	const excluded = resolveToolPreferences({ ...options, argv: ["node", "pi", "--exclude-tools", "l*"] });
	assert.deepEqual(excluded.denied, ["ls"]);
	assert.deepEqual(excluded.missingDefaults, []);
	assert.deepEqual(resolveToolPreferences({ ...options, defaultTools: undefined }).missingDefaults, [], "implicit native tools were deactivated");
	assert.deepEqual(resolveToolPreferences({ ...options, platform: "linux", preferredTools: ["powershell", "grep"] }).missingDefaults, ["grep", "find", "ls"]);
	const replaced = resolveToolPreferences({ ...options, tools: tools.map(t => ["code_outline", "find"].includes(t.name)
		? { ...t, sourceInfo: { source: "extension", path: "/other/plugin.ts" } } : t), allows: name => name !== "read" });
	assert.deepEqual(replaced.denied, ["read"]);
	assert.deepEqual(replaced.missingDefaults, ["project_index", "grep", "ls", "powershell"]);
});

test("persona preference summaries show platform-applicable names, including uninstalled custom tools", () => {
	const preferredTools = ["powershell", "missing_tool", "grep"];
	const linux = resolveToolPreferences({ ...advisoryProfile, preferredTools, platform: "linux" });
	assert.deepEqual(linux.applicablePreferences, ["missing_tool", "grep"]);
	assert.deepEqual(linux.unavailable, ["missing_tool"]);
	assert.deepEqual(linux.missingDefaults, ["grep", "find", "ls"]);
	const windows = resolveToolPreferences({ ...advisoryProfile, preferredTools, platform: "win32" });
	assert.deepEqual(windows.applicablePreferences, preferredTools);
	assert.deepEqual(windows.unavailable, ["missing_tool"]);
	assert.deepEqual(windows.missingDefaults, ["powershell", "grep", "find", "ls"]);
});

test("combine preferences and general advice; preserve implicit native activation on the first explicit setting", () => {
	const names = ["grep", "find", "ls", "powershell"];
	const tools = [...advisoryProfile.tools.filter(t => t.name !== "codemode"),
		{ name: "codemode", sourceInfo: { source: "builtin", path: "builtin:codemode" }, exposure: "model-only" },
		{ name: "project_index", sourceInfo: { source: "extension" } }];
	const options = { ...advisoryProfile, tools, defaultTools: undefined,
		active: [...activeBase.slice(0, 4), ...names], preferredTools: ["ls", "project_index", "missing"] };
	const implicit = resolveToolPreferences(options);
	assert.deepEqual(implicit.missingDefaults, ["project_index", "codemode"]);
	assert.deepEqual(implicit.proposal, ["+grep", "+find", "+ls", "+powershell", "+codemode"], "only trusted defaults enter the user fix");
	assert.deepEqual(implicit.unavailable, ["missing"]);
	assert.deepEqual(implicit.inactive, ["project_index", "codemode"]);
	assert.deepEqual(resolveToolPreferences({ ...options, preferredTools: [] }).missingDefaults, []);
	const additive = resolveToolPreferences({ ...options, defaultTools: ["+find", "+other"], active: [...activeBase.slice(0, 4), "find"],
		allows: name => name !== "ls" });
	assert.deepEqual(additive.denied, ["ls"]);
	assert.deepEqual(additive.missingDefaults, ["project_index", "grep", "powershell", "codemode"]);
	assert.deepEqual(additive.proposal, ["+find", "+other", "+grep", "+powershell", "+codemode"]);
	for (const defaultTools of [[], ["read"], ["-grep"], ["+\u001b[0m"], ["+foo\n"]]) {
		const blocked = resolveToolPreferences({ ...options, defaultTools });
		assert.equal(blocked.proposal, undefined);
		assert.deepEqual(blocked.missingDefaults, []);
	}
	const replacement = tools.map(t => t.name === "codemode" ? { ...t, sourceInfo: { source: "extension" } } : t);
	assert.equal(resolveToolPreferences({ ...options, tools: replacement }).proposal, undefined);
	assert.equal(resolveToolPreferences({ ...options, argv: ["node", "pi", "--exclude-tools", "foo"] }).proposal, undefined);
});

test("additive native tool advisory reports only missing, eligible builtin names for the current platform", () => {
	assert.deepEqual(missingNativeToolDefaults(advisoryProfile), ["grep", "find", "ls", "powershell"]);
	assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, platform: "linux" }), ["grep", "find", "ls"]);
	const tools = advisoryProfile.tools.filter(tool => tool.name !== "ls").map(tool =>
		tool.name === "find" ? { ...tool, sourceInfo: { source: "extension" } } : tool);
	assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, tools, active: [...activeBase, "grep"] }), ["powershell"]);
	assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, allows: name => name === "ls" }), ["ls"]);
	assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, defaultTools: ["+codemode", "+find"], active: [...activeBase, "grep", "ls", "powershell"] }), []);
	for (const exposure of ["hidden", "codemode", "deferred"] as const) {
		const scoped = advisoryProfile.tools.map(tool => tool.name === "find" ? { ...tool, exposure } : tool);
		assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, tools: scoped, allows: name => name === "find" }), []);
	}
});

test("native tool advisory stays quiet for restricted, explicit or malformed selections", () => {
	for (const defaultTools of [undefined, [], ["read", "bash"], ["+codemode", "read"], ["+codemode", "-grep"], ["+"], ["+ "], ["+codemode,-ls"]]) {
		assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, defaultTools }), []);
	}
	for (const selection of [["--tools", "+codemode"], ["-t", "read,bash,edit,write"], ["--no-builtin-tools"], ["--no-tools"], ["-xt", "find"]]) {
		assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, argv: ["node", "pi", ...selection] }), []);
	}
	assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, active: activeBase.filter(name => name !== "edit") }), []);
	const replacedBase = advisoryProfile.tools.map(tool => tool.name === "read" ? { ...tool, sourceInfo: { source: "extension" } } : tool);
	assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, tools: replacedBase }), []);
	assert.deepEqual(missingNativeToolDefaults({ ...advisoryProfile, active: [...activeBase, "grep", "find", "ls", "powershell"] }), []);
});

test("native tools include only host-registered tools and platform PowerShell", () => {
	const tools = ["read", "bash", "grep", "find", "ls", "powershell"].map((name) => ({ name, sourceInfo: { source: "builtin" } }));
	assert.deepEqual(nativeToolNames(tools, "win32"), ["grep", "find", "ls", "powershell"]);
	assert.deepEqual(nativeToolNames(tools, "linux"), ["grep", "find", "ls"]);
	assert.deepEqual(nativeToolNames([{ name: "read", sourceInfo: { source: "builtin" } }], "win32"), []);
	assert.deepEqual(nativeToolNames([{ name: "grep", sourceInfo: { source: "extension" } }], "win32"), [], "never activates an extension override as if it were the host implementation");
});

test("activation only adds existing host tools, leaves custom overrides untouched, and preserves active names", () => {
	let active = ["read", "bash", "edit", "write"];
	let writes = 0;
	const pi = {
		getAllTools: () => ["read", "bash", "edit", "write", "grep", "find", "ls", "powershell"].map((name) => ({ name, sourceInfo: { source: "builtin" } })),
		getActiveTools: () => active,
		getSettings: () => ({}),
		setActiveTools: (names: string[]) => { active = names; writes++; },
	};
	activateNativeTools(pi as unknown as ExtensionAPI, "linux");
	assert.deepEqual(active, ["read", "bash", "edit", "write", "grep", "find", "ls"]);
	assert.equal(writes, 1);
	activateNativeTools(pi as unknown as ExtensionAPI, "linux");
	assert.equal(writes, 1, "already active host tools are left alone");
	const custom = { ...pi, getAllTools: () => [{ name: "grep", sourceInfo: { source: "extension" } }] };
	activateNativeTools(custom as unknown as ExtensionAPI, "linux");
	assert.equal(writes, 1, "custom override is not touched or activated");
});

test("native activation preserves a loadout with builtins disabled", () => {
	let writes = 0;
	const pi = {
		getAllTools: () => ["grep", "find", "ls"].map((name) => ({ name, sourceInfo: { source: "builtin" } })),
		getActiveTools: () => ["extension-tool"],
		getSettings: () => ({}),
		setActiveTools: () => { writes++; },
	};
	activateNativeTools(pi as unknown as ExtensionAPI, "linux");
	assert.equal(writes, 0);
});

test("an extension tool named read is not evidence that builtin tools are enabled", () => {
	let writes = 0;
	const pi = {
		getAllTools: () => [{ name: "read", sourceInfo: { source: "extension" } }, { name: "grep", sourceInfo: { source: "builtin" } }],
		getActiveTools: () => ["read"], getSettings: () => ({}), setActiveTools: () => { writes++; },
	};
	activateNativeTools(pi as unknown as ExtensionAPI, "linux");
	assert.equal(writes, 0);
});

test("a partial explicit base-tool loadout does not restore default native tools", () => {
	let active = ["read"];
	let writes = 0;
	const pi = {
		getAllTools: () => ["read", "bash", "edit", "write", "grep", "find", "ls"].map((name) => ({ name, sourceInfo: { source: "builtin" } })),
		getActiveTools: () => active,
		getSettings: () => ({}),
		setActiveTools: (names: string[]) => { active = names; writes++; },
	};
	activateNativeTools(pi as unknown as ExtensionAPI, "linux");
	assert.deepEqual(active, ["read"], "SDK noTools:'builtin' with tools:['+read'] must keep its explicit loadout");
	assert.equal(writes, 0);
});

test("native activation preserves an explicit Pi CLI tool allowlist", () => {
	const previousArgv = process.argv;
	let active = ["read", "bash", "edit", "write"];
	let writes = 0;
	const pi = {
		getAllTools: () => ["read", "bash", "edit", "write", "grep", "find", "ls"].map((name) => ({ name, sourceInfo: { source: "builtin" } })),
		getActiveTools: () => active,
		getSettings: () => ({}),
		setActiveTools: (names: string[]) => { active = names; writes++; },
	};
	try {
		process.argv = [...previousArgv, "--tools", "read,bash,edit,write"];
		activateNativeTools(pi as unknown as ExtensionAPI, "linux");
		assert.deepEqual(active, ["read", "bash", "edit", "write"]);
		assert.equal(writes, 0);
	} finally {
		process.argv = previousArgv;
	}
});

test("native tool restrictions come from Pi CLI options, not profile paths or prompt text", () => {
	assert.equal(cliToolLoadoutIsExplicit(["node", "pi", "--agent-dir", "--no-tools"]), false);
	assert.equal(cliToolLoadoutIsExplicit(["node", "pi", "--agent-dir", "--", "--no-tools"]), true);
	assert.equal(cliToolLoadoutIsExplicit(["node", "pi", "--append-system-prompt", "--no-tools"]), false);
	assert.equal(cliToolLoadoutIsExplicit(["node", "pi", "--", "--no-tools"]), false);
});

test("a native CLI loadout can be an allowlist or tool modifiers", () => {
	assert.equal(cliToolLoadoutIsExplicit(["node", "pi", "--tools", "read,bash"]), true);
	assert.equal(cliToolLoadoutIsExplicit(["node", "pi", "-t", "+grep,-ls"]), true);
	assert.equal(cliToolLoadoutIsExplicit(["node", "pi", "--no-builtin-tools"]), true);
	assert.equal(cliToolLoadoutIsExplicit(["node", "pi", "--other"]), false);
});

test("native defaults augment only an absent grant, never an explicit allowlist", () => {
	assert.deepEqual(withNativeToolDefaults(undefined, ["grep", "find", "ls"]), ["+grep", "+find", "+ls"]);
	assert.deepEqual(withNativeToolDefaults([], ["grep"]), []);
	assert.deepEqual(withNativeToolDefaults(["read"], ["grep"]), ["read"]);
	assert.deepEqual(withNativeToolDefaults(["+grep", "-ls"], ["grep", "find", "ls"]), ["+grep", "-ls"]);
	assert.deepEqual(nativeToolsForHostDefaults(undefined, ["grep", "find"]), ["grep", "find"]);
	assert.deepEqual(nativeToolsForHostDefaults(["read", "bash"], ["grep", "find"]), []);
});
