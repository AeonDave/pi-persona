/** Qualification safety boundaries. No Pi imports: these checks also run in the offline unit suite. */
import assert from "node:assert/strict";
import { watch } from "node:fs";
import { mkdir, readFile, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { MIN_PI_VERSION } from "../../src/core/pi-compat.ts";

/** Qualification targets the current declared SDK only, not a historical-host matrix. */
export function requireCurrentPiHost(version: string): void {
	assert.equal(version, MIN_PI_VERSION, `Expected current Pi host ${MIN_PI_VERSION}, found ${version}`);
}

export const HOST_PEERS = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-agent-core", "@earendil-works/pi-ai", "@earendil-works/pi-tui", "typebox"] as const;

export function qualificationEnv(inherited: NodeJS.ProcessEnv, agentDir: string): NodeJS.ProcessEnv {
	const plumbing = new Set(["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "COMSPEC", "PATHEXT"]);
	return {
		...Object.fromEntries(Object.entries(inherited).filter(([key]) => plumbing.has(key.toUpperCase()))),
		HOME: agentDir, USERPROFILE: agentDir, APPDATA: agentDir, LOCALAPPDATA: agentDir,
		PI_AGENT_DIR: agentDir, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1",
		NODE_TLS_REJECT_UNAUTHORIZED: "1",
	};
}

/** Clear exactly the candidate package within a copied host before extracting a fresh tarball. */
export async function resetCandidatePackage(hostRoot: string): Promise<string> {
	const destination = join(hostRoot, "node_modules", "@aeondave", "pi-persona");
	await rm(destination, { recursive: true, force: true });
	await mkdir(destination, { recursive: true });
	return destination;
}

/** Compare canonical paths with path boundaries; string-prefix checks admit sibling directories. */
export async function isRealPathWithin(root: string, candidate: string): Promise<boolean> {
	const [realRoot, realCandidate] = await Promise.all([realpath(root), realpath(candidate)]);
	const pathFromRoot = relative(realRoot, realCandidate);
	return pathFromRoot === "" || (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot));
}

interface PackageManifest {
	name: string; version: string; files?: string[];
	pi?: { extensions?: string[] };
	peerDependencies?: Record<string, string>;
	dependencies?: Record<string, string>;
}

/** npm reports the packed artifact in an array or an object keyed by package name. */
export function parsePackedPackage(output: string, expected: Pick<PackageManifest, "name" | "version">): {
	filename: string; integrity: string; files: string[];
} {
	const report: unknown = JSON.parse(output);
	let packed: unknown;
	if (Array.isArray(report)) {
		assert.equal(report.length, 1, "Expected exactly one package in the npm pack report");
		packed = report[0];
	} else {
		assert.ok(report && typeof report === "object", "Expected an npm pack report");
		const keys = Object.keys(report);
		assert.equal(keys.length, 1, "Expected exactly one package in the npm pack report");
		assert.equal(keys[0], expected.name, "Unexpected package name in the npm pack report key");
		packed = Reflect.get(report, expected.name);
	}
	assert.ok(packed && typeof packed === "object" && !Array.isArray(packed), "Missing artifact in the npm pack report");
	const { name, version, filename, integrity, files } = packed as Record<string, unknown>;
	assert.equal(name, expected.name, "Unexpected package name in the npm pack report");
	assert.equal(version, expected.version, "Unexpected package version in the npm pack report");
	assert.ok(typeof filename === "string" && filename.endsWith(".tgz") && !/[\\/:\0]/u.test(filename), "Invalid filename in the npm pack report");
	assert.ok(typeof integrity === "string" && integrity.length > 0, "Missing integrity in the npm pack report");
	assert.ok(Array.isArray(files), "Missing files in the npm pack report");
	return {
		filename,
		integrity,
		files: files.map((entry: unknown) => {
			assert.ok(entry && typeof entry === "object" && "path" in entry && typeof entry.path === "string", "Invalid file path in the npm pack report");
			return entry.path;
		}),
	};
}

export function inspectPackage(manifest: PackageManifest, files: readonly string[]): { extensions: string[]; fileCount: number; runtimeDependencies: string[] } {
	assert.equal(manifest.name, "@aeondave/pi-persona");
	assert.ok(manifest.files?.length, "Package needs an explicit allowlist");
	for (const peer of HOST_PEERS) {
		assert.equal(manifest.peerDependencies?.[peer], "*", `Host peer ${peer} must use a wildcard`);
		assert.equal(manifest.dependencies?.[peer], undefined, `Host package ${peer} must not be a runtime dependency`);
	}
	const automatic = new Set(["package.json", "README.md", "LICENSE", "LICENSE.md"]);
	const matches = (file: string, entry: string) => file === entry || file.startsWith(`${entry}/`);
	for (const file of files) {
		assert.ok(!file.includes("\\") && !file.startsWith("/") && !file.split("/").includes(".."), `Unsafe package path: ${file}`);
		assert.ok(!file.split("/").includes("node_modules"), `Bundled dependency: ${file}`);
		assert.ok(automatic.has(file) || manifest.files.some((entry) => matches(file, entry)), `Outside package allowlist: ${file}`);
	}
	const extensions = (manifest.pi?.extensions ?? []).map((path) => path.replace(/^\.\//, ""));
	assert.ok(extensions.length > 0, "Missing package extension declaration");
	for (const entry of extensions) assert.ok(files.includes(entry), `Missing declared extension: ${entry}`);
	for (const entry of manifest.files) {
		assert.ok(files.some((file) => matches(file, entry)), `Missing declared resource: ${entry}`);
	}
	return { extensions, fileCount: files.length,
		runtimeDependencies: Object.entries(manifest.dependencies ?? {}).map(([name, version]) => `${name}@${version}`) };
}

export type Receipt = Record<string, unknown>;

/** Subscribe BEFORE the initial read, so an append during setup cannot be lost. Ignore only an
 * unfinished final line; malformed complete records fail closed. No timer/sleep polling. */
export function waitForReceipt(file: string, predicate: (row: Receipt) => boolean, timeoutMs: number): Promise<Receipt> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (error?: unknown, row?: Receipt) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			watcher.close();
			if (error) reject(error); else resolve(row!);
		};
		const scan = async () => {
			try {
				const lines = (await readFile(file, "utf8")).split("\n").slice(0, -1);
				for (const line of lines) {
					if (!line) continue;
					const row: Receipt = JSON.parse(line);
					if (predicate(row)) { finish(undefined, row); return; }
				}
			} catch (error) { finish(error); }
		};
		const watcher = watch(file, () => { void scan(); });
		watcher.on("error", finish);
		const timer = setTimeout(() => finish(new Error(`Receipt deadline exceeded (${timeoutMs} ms): ${file}`)), timeoutMs);
		void scan();
	});
}
