import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

import { VERSION } from "@earendil-works/pi-coding-agent";
import { isSupportedPiVersion, MIN_PI_VERSION } from "../../../src/core/pi-compat.ts";

test("the supported stable floor distinguishes prereleases and ignores build metadata", () => {
	assert.equal(isSupportedPiVersion(MIN_PI_VERSION), true);
	assert.equal(isSupportedPiVersion(`${MIN_PI_VERSION}+local.1`), true);
	assert.equal(isSupportedPiVersion("2.0.0-beta.1"), true);
	for (const version of ["1.9.0", `${MIN_PI_VERSION}-rc.1`, `${MIN_PI_VERSION}bad`, "garbage"]) {
		assert.equal(isSupportedPiVersion(version), false, version);
	}
});

test("the supported host target matches all four pinned Pi development packages", () => {
	assert.equal(VERSION, MIN_PI_VERSION);
	const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { devDependencies: Record<string, string> };
	for (const name of ["pi-agent-core", "pi-ai", "pi-coding-agent", "pi-tui"]) {
		assert.equal(pkg.devDependencies[`@earendil-works/${name}`], MIN_PI_VERSION, name);
	}
});
