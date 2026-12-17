import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../../", import.meta.url);

test("release metadata stays aligned", () => {
	const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { name: string; version: string };
	const lock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8")) as {
		name: string;
		version: string;
		packages: Record<string, { name?: string; version?: string }>;
	};
	const readme = readFileSync(new URL("README.md", root), "utf8");
	const changelog = readFileSync(new URL("CHANGELOG.md", root), "utf8");

	assert.equal(pkg.name, "@aeondave/pi-persona");
	assert.equal(lock.name, pkg.name, "package-lock top-level name must match package.json");
	assert.equal(lock.packages[""]?.name, pkg.name, "package-lock root package name must match package.json");
	assert.ok(readme.includes(`pi install npm:${pkg.name}`));
	assert.ok(readme.includes(`\`pi install npm:${pkg.name}@${pkg.version}\``));
	assert.equal(lock.version, pkg.version, "package-lock top-level version must match package.json");
	assert.equal(lock.packages[""]?.version, pkg.version, "package-lock root package version must match package.json");
	assert.ok(readme.includes(`\`pi install git:github.com/AeonDave/pi-persona@v${pkg.version}\``));
	const latest = changelog.split(/\r?\n/).find((line) => /^## \[\d/.test(line));
	assert.ok(latest?.startsWith(`## [${pkg.version}](https://github.com/AeonDave/pi-persona/releases/tag/v${pkg.version})`),
		"the latest numbered changelog entry must link to the current release");
});

test("Node minimum, development types and CI agree on the supported major", () => {
	const read = (file: string) => readFileSync(new URL(file, root), "utf8");
	const pkg = JSON.parse(read("package.json"));
	const lock = JSON.parse(read("package-lock.json")).packages;
	assert.equal(pkg.engines.node, ">=26.0.0");
	assert.equal(lock[""].engines.node, pkg.engines.node);
	const major = pkg.engines.node.slice(2).split(".")[0];
	assert.equal(read(".node-version").trim(), major);
	assert.match(read(".github/workflows/test.yml"), /^\s*node-version-file: \.node-version\s*$/m);
	assert.equal(pkg.devDependencies["@types/node"].split(".")[0], `^${major}`);
	assert.equal(lock["node_modules/@types/node"].version.split(".")[0], major);
});

test("Pi supplies host packages through peer dependencies without runtime copies", () => {
	const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as {
		peerDependencies: Record<string, string>;
		devDependencies: Record<string, string>;
		dependencies?: Record<string, string>;
	};
	for (const name of ["@earendil-works/pi-ai", "@earendil-works/pi-agent-core",
		"@earendil-works/pi-coding-agent", "@earendil-works/pi-tui", "typebox"]) {
		assert.equal(pkg.peerDependencies[name], "*", `${name} is supplied by Pi`);
		assert.equal(pkg.dependencies?.[name], undefined, `do not install a second runtime copy of ${name}`);
		assert.ok(pkg.devDependencies[name], `${name} remains available for development and tests`);
	}
});

test("npm publication is public and explicitly allowlists documentation and artwork", () => {
	const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as {
		version: string;
		publishConfig: { access: string };
		repository: { type: string; url: string };
		files: string[];
		pi: { image: string; video: string };
	};
	assert.equal(pkg.publishConfig?.access, "public");
	assert.equal(pkg.repository?.url, "git+https://github.com/AeonDave/pi-persona.git");
	for (const [url, base, asset] of [
		[pkg.pi.image, "https://raw.githubusercontent.com/AeonDave/pi-persona/", "assets/banner.png"],
		[pkg.pi.video, "https://cdn.jsdelivr.net/gh/AeonDave/pi-persona@", "assets/demo.mp4"],
	] as const) {
		assert.equal(url, `${base}v${pkg.version}/${asset}`, `${asset} must use the current release tag`);
		assert.ok(pkg.files.includes(asset));
		assert.ok(readFileSync(new URL(asset, root)).length > 0);
	}
	for (const path of ["src", "personas", "agents", "contracts", "presets", "teams.yaml",
		"docs/ARCHITECTURE.md", "docs/REFERENCE.md", "assets/banner.png", "assets/workflow.png", "CHANGELOG.md", "SECURITY.md", "LICENSE"]) {
		assert.ok(pkg.files.includes(path), `publish required resource: ${path}`);
	}
	for (const path of pkg.files) {
		assert.doesNotMatch(path, /^(?:docs|assets)\/?$|\*|reddit-post|banner-options|^scripts(?:\/|$)/,
			"drafts, alternative artwork and development harnesses must not enter npm artifacts");
	}
});

test("sources import host packages only through entries Pi's extension loader resolves", () => {
	// Pi aliases each host package to its root entry, so `<package>/dist/...` type-checks and runs
	// under Node but fails when Pi loads the extension.
	const resolvable = new Set(["@earendil-works/pi-coding-agent", "@earendil-works/pi-agent-core", "@earendil-works/pi-tui",
		"@earendil-works/pi-ai", "@earendil-works/pi-ai/compat", "@earendil-works/pi-ai/models", "@earendil-works/pi-ai/oauth",
		"@earendil-works/pi-ai/providers/all", "typebox", "typebox/compile", "typebox/value"]);
	const src = new URL("src/", root);
	for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
		if (!file.endsWith(".ts")) continue;
		const source = readFileSync(new URL(file.replaceAll("\\", "/"), src), "utf8");
		for (const [, specifier] of source.matchAll(/(?:from|import\()\s*"((?:@earendil-works\/|typebox)[^"]*)"/g))
			assert.ok(resolvable.has(specifier!), `${file} imports ${specifier}, which Pi's extension loader cannot resolve`);
	}
});
