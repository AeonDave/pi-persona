/** A fixed two-file fixture. Never resume arbitrary code, sessions, or user paths. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runQualificationProcess } from "./package-qualification-process.ts";
import { qualificationEnv } from "./package-qualification.ts";

// Shared snapshot format, independent of the experiment using it.
const checkpointFormat = "locker-recovery-v2";
export const keys = ["red", "blue"] as const;
type Key = typeof keys[number];
type Sources = Readonly<Record<Key, string>>;
const paused = 75;
const checkpoint = "locker-checkpoint.json";
const sha = (data: string) => createHash("sha256").update(data).digest("hex");

export function readClaim(key: Key, source: string) {
	const [id, locker] = source.split(": ");
	return `${key}=${locker} [${id}]`;
}

function identity(key: Key, source: string, claim: string) {
	return sha(JSON.stringify([checkpointFormat, key, source, claim]));
}

export function snapshot(key: Key, source: string, claim = readClaim(key, source)) {
	return { key, claim, digest: identity(key, source, claim) };
}

function requireAccess(allowed: ReadonlySet<string>) {
	for (const key of keys) if (!allowed.has(key)) throw new Error(`Access denied: ${key}`);
}

/** Missing or ambiguous evidence means recompute. Lost permission means stop instead. */
export function preview(entries: readonly ReturnType<typeof snapshot>[], current: Sources, allowed: ReadonlySet<string>) {
	requireAccess(allowed);
	const saved: Partial<Record<Key, string>> = {};
	for (const key of keys) {
		const matches = entries.filter(entry => entry.key === key);
		const entry = matches[0];
		if (matches.length === 1 && entry && entry.digest === identity(key, current[key], entry.claim)) saved[key] = entry.claim;
	}
	const reusable = keys.filter(key => saved[key] !== undefined);
	const stale: string[] = keys.filter(key => saved[key] === undefined);
	if (stale.length) stale.push("synthesis", "review");
	return { saved, reusable, stale };
}

/** On these two ordered sources, a prefix ends at the first missing finding. */
export function reusableClaims(policy: "restart" | "prefix" | "selective", saved: Partial<Record<Key, string>>) {
	if (policy === "restart") return {};
	if (policy === "prefix" && saved.red === undefined) return {};
	return saved;
}

async function restore(expected: string | undefined, grants: string[]) {
	const allowed = new Set(grants);
	requireAccess(allowed);
	const data = await readFile(checkpoint, "utf8");
	assert.equal(sha(data), expected, "checkpoint changed after writer exit");
	const { writerPid, rows }: { writerPid: number; rows: ReturnType<typeof snapshot>[] } = JSON.parse(data);
	const current = { red: await readFile("red", "utf8"), blue: await readFile("blue", "utf8") };
	return { writerPid, readerPid: process.pid, captured: rows, current, ...preview(rows, current, allowed) };
}

export type SourcePlan = Awaited<ReturnType<typeof restore>>;

if (import.meta.main) {
	const [stage, expected, ...grants] = process.argv.slice(2);
	if (stage === "capture") {
		const rows = await Promise.all(keys.map(async key => snapshot(key, await readFile(key, "utf8"))));
		const data = JSON.stringify({ writerPid: process.pid, rows });
		await writeFile(checkpoint, data, { flag: "wx" });
		console.log(sha(data));
		process.exitCode = paused; // Intentional stop before synthesis, not a power loss.
	} else {
		assert.equal(stage, "preview");
		console.log(JSON.stringify(await restore(expected, grants)));
	}
}

export function sourceStage(dir: string, stage: "capture" | "preview", ...args: string[]) {
	return runQualificationProcess(process.execPath,
		["--import", import.meta.resolve("tsx"), fileURLToPath(import.meta.url), stage, ...args],
		{ cwd: dir, env: qualificationEnv(process.env, dir), timeoutMs: 30_000 });
}

/** Each counterfactual starts from the same sealed checkpoint, never the previous trial. */
export async function interruptedSources(original: Sources, variants: readonly Sources[]) {
	const dir = await mkdtemp(join(tmpdir(), "pi-persona-locker-"));
	try {
		for (const key of keys) await writeFile(join(dir, key), original[key]);
		const child = await sourceStage(dir, "capture");
		assert.equal(child.code, paused, child.stderr);
		const digest = child.stdout.trim();
		const plans: SourcePlan[] = [];
		for (const variant of variants) {
			for (const key of keys) await writeFile(join(dir, key), variant[key]);
			const reader = await sourceStage(dir, "preview", digest, ...keys);
			assert.equal(reader.code, 0, reader.stderr);
			const plan: SourcePlan = JSON.parse(reader.stdout);
			assert.deepEqual(plan.current, variant);
			plans.push(plan);
		}
		assert.ok(plans[0], "no recovery variants");
		const { writerPid, captured: findings } = plans[0];
		return { checkpoint: { writerPid, exitCode: child.code, digest, findings }, plans };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
