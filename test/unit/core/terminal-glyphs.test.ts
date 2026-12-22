import assert from "node:assert/strict";
import test from "node:test";
import { terminalGlyphs } from "../../../src/core/terminal-glyphs.ts";

test("each platform gets the richest characters its terminal can show", () => {
	for (const [expected, platform, env] of [
		["full", "win32", { WT_SESSION: "1" }],
		["full", "win32", { WT_PROFILE_ID: "{1}", TERM: "xterm-256color" }],
		["basic", "win32", {}],
		["full", "darwin", { TERM: "xterm-256color", TERM_PROGRAM: "Apple_Terminal" }],
		["full", "darwin", { TERM: "xterm-256color", LC_CTYPE: "UTF-8" }],
		["full", "linux", { TERM: "xterm-256color", LANG: "it_IT.UTF-8" }],
		["full", "linux", { TERM: "xterm-256color", LC_ALL: "", LANG: "C.utf8" }],
		["basic", "linux", { TERM: "linux", LANG: "en_US.UTF-8" }],
		["ascii", "linux", { TERM: "xterm", LANG: "C" }],
		["ascii", "linux", { TERM: "dumb" }],
		["ascii", "darwin", { TERM: "xterm-256color", NO_COLOR: "1" }],
	] as const) assert.equal(terminalGlyphs(env, platform), expected, `${platform} ${JSON.stringify(env)}`);
});
