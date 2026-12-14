import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { MIN_PI_VERSION } from "../../src/core/pi-compat.ts";

export type Selection = { provider: string; id: string; authPath?: string };
export const PERSONA = "eval-investigator";
export const TIMEOUT_MS = 60_000;
export const MAX_TOKENS = 256;
export const settings = {
	cacheWarming: "off", compaction: { enabled: false },
	retry: { enabled: false, provider: { maxRetries: 0, timeoutMs: TIMEOUT_MS } },
} as const;

/** Sequential CLI pilot: Pi and Persona select their profile using process-global environment. */
export async function withEvalWorkspace<T>(model: Selection | undefined, run: (root: string, cwd: string) => Promise<T>) {
	assert.equal(VERSION, MIN_PI_VERSION, "Pilot requires the supported Pi SDK");
	if (model?.authPath !== undefined) {
		assert.ok(isAbsolute(model.authPath), "--auth-file requires an absolute path");
		assert.ok((await stat(model.authPath)).isFile(), "--auth-file expected a file");
	}
	const root = await mkdtemp(join(tmpdir(), "pi-persona-eval-"));
	const isolated = /^PI_(?:PERSONA_.*|AGENT_DIR|CODING_AGENT_DIR|OFFLINE)$/i;
	const previous = Object.entries(process.env).filter(([key]) => isolated.test(key));
	for (const [key] of previous) delete process.env[key];
	try {
		process.env.PI_OFFLINE = "1"; // Suppress Pi package/catalog refresh, not the explicitly selected stream.
		process.env.PI_PERSONA_DEFAULT = PERSONA;
		process.env.PI_PERSONA_PERSIST = "off";
		const cwd = join(root, "workspace");
		await mkdir(cwd);
		return await run(root, cwd);
	} finally {
		for (const key of Object.keys(process.env)) if (isolated.test(key)) delete process.env[key];
		for (const [key, value] of previous) process.env[key] = value;
		await rm(root, { recursive: true, force: true });
	}
}
