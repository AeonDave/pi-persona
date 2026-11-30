import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { copyHostInstallation } from "../../../scripts/lib/copy-host-installation.ts";

test("copying an installed SDK retains its hoisted transitive, peer and optional packages by identity", async (t) => {
	const temp = await mkdtemp(join(tmpdir(), "pi-persona-copy-host-"));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const install = join(temp, "source");
	async function pkg(parent: string, name: string, fields: object = {}) {
		const root = join(parent, "node_modules", name);
		await mkdir(root, { recursive: true });
		await writeFile(join(root, "package.json"), JSON.stringify({ name, version: "1.0.0", type: "module", ...fields }));
		return root;
	}
	const pi = "@earendil-works/pi-coding-agent";
	const ai = "@earendil-works/pi-ai";
	const telemetry = "@earendil-works/pi-telemetry";
	const host = await pkg(install, pi, { dependencies: { [ai]: "*", schema: "*" } });
	const hostAi = await pkg(install, ai, { dependencies: { [telemetry]: "*" }, peerDependencies: { schema: "*", addon: "*", unavailable: "*" },
		peerDependenciesMeta: { addon: { optional: true }, unavailable: { optional: true } },
		optionalDependencies: { platform: "*", absent: "*" } });
	await pkg(install, telemetry, { dependencies: { [ai]: "*" }, peerDependencies: { schema: "*" } });
	await pkg(install, "schema");
	await pkg(hostAi, "schema", { version: "2.0.0" });
	await pkg(install, "platform");
	await pkg(install, "addon");
	await pkg(host, "extraneous");
	const copy = join(temp, "copy");
	const copiedHost = join(copy, "node_modules", pi);
	await copyHostInstallation(host, copy);
	const locate = async (from: string, name: string) =>
		dirname(await realpath(findPackageJSON(name, pathToFileURL(join(from, "probe.mjs")))!));
	const copiedAi = await locate(copiedHost, ai);
	const copiedTelemetry = await locate(copiedAi, telemetry);
	assert.equal(await locate(copiedTelemetry, ai), copiedAi, "the dependency cycle returns the same package");
	assert.equal(await locate(copiedHost, "schema"), await locate(copiedTelemetry, "schema"));
	assert.notEqual(await locate(copiedAi, "schema"), await locate(copiedHost, "schema"), "the peer selected by each importer stays distinct");
	// locate resolves junctions and Windows short paths, including aliases in the CI temp root.
	const copiedRoot = await realpath(copy);
	for (const name of ["platform", "addon"]) {
		const resolved = await locate(copiedAi, name);
		assert.ok(resolved.startsWith(copiedRoot + sep), `${name} resolved outside ${copiedRoot}: ${resolved}`);
	}
	await assert.rejects(locate(copiedAi, "absent"), { code: "ERR_MODULE_NOT_FOUND" });
	await assert.rejects(locate(copiedAi, "unavailable"), { code: "ERR_MODULE_NOT_FOUND" });
	assert.equal(existsSync(join(copiedHost, "node_modules", "extraneous")), false);
	await pkg(install, telemetry, { dependencies: { missing: "*" } });
	await assert.rejects(copyHostInstallation(host, join(temp, "broken")), /missing/);
});
