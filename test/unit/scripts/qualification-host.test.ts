import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { registerQualificationHost } from "../../../scripts/lib/qualification-host.ts";

test("qualification imports use the selected host's nested and hoisted exports, never the caller's copy", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-host-layout-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const install = join(root, "install");
	const caller = join(root, "caller");
	async function fixturePackage(parent: string, name: string, label: string) {
		const dir = join(parent, "node_modules", name);
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, "package.json"), JSON.stringify({
			name, type: "module", exports: { ".": { import: "./entry.js" }, "./providers/faux": "./faux.js" },
		}));
		await writeFile(join(dir, "entry.js"), `export default ${JSON.stringify(label)}`);
		await writeFile(join(dir, "faux.js"), `export default ${JSON.stringify(label + "/faux")}`);
		return dir;
	}
	const host = await fixturePackage(install, "@earendil-works/pi-coding-agent", "host");
	await fixturePackage(install, "@earendil-works/pi-ai", "hoisted-shadow");
	const nestedAi = await fixturePackage(host, "@earendil-works/pi-ai", "nested-ai");
	await fixturePackage(nestedAi, "typebox", "ai-private-schema");
	await writeFile(join(nestedAi, "faux.js"), "export { default } from 'typebox';");
	await fixturePackage(install, "@earendil-works/pi-tui", "hoisted-tui");
	await fixturePackage(host, "typebox", "host-schema");
	await fixturePackage(caller, "@earendil-works/pi-mcp", "caller-only");
	await fixturePackage(caller, "typebox", "caller-schema");
	const consumer = join(caller, "consumer.mjs");
	await writeFile(consumer, "export const load = async (name) => (await import(name)).default;");
	const { load } = await import(pathToFileURL(consumer).href);
	const routes = registerQualificationHost(pathToFileURL(join(host, "entry.js")).href);
	try {
		assert.equal(await load("@earendil-works/pi-coding-agent"), "host");
		assert.equal(await load("@earendil-works/pi-ai"), "nested-ai");
		assert.equal(await load("@earendil-works/pi-ai/providers/faux"), "ai-private-schema", "imports inside the selected SDK retain their own resolution");
		assert.equal(await load("@earendil-works/pi-tui"), "hoisted-tui");
		assert.equal(await load("typebox"), "host-schema");
		await assert.rejects(load("@earendil-works/pi-mcp"), { code: "ERR_MODULE_NOT_FOUND" });
	} finally { routes.deregister(); }
});
