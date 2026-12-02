import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	assessOrderLabelEdit, CURRENT_PREFIX, INITIAL_FILE, INITIAL_LABELS,
	MAX_ARTIFACT_BYTES, OBSOLETE_PREFIX, RESUME_PROMPT,
} from "../../../scripts/lib/compaction-evaluation.ts";

test("the compaction pilot grades the actual source edit", async () => {
	const edited = { ...INITIAL_LABELS, return: "folio-r7:{orderId}" };
	const module = (labels: object) => `export const orderLabels = Object.freeze(${JSON.stringify(labels)});\n`;
	assert.equal((await assessOrderLabelEdit(module(edited))).passed, true);
	const alternative = "export const orderLabels = Object.freeze({ shipment: 'dispatch:{orderId}', cancellation: 'void:{orderId}', /* comment */ return: `folio-r7:{orderId}`, });";
	assert.equal((await assessOrderLabelEdit(alternative)).passed, true);
	assert.equal((await assessOrderLabelEdit(INITIAL_FILE)).fileChanged, false);
	for (const invalid of [
		INITIAL_FILE,
		module({ ...edited, return: "draft-b2:{orderId}" }),
		module({ ...edited, return: "folio-r7:" }),
		module({ ...edited, shipment: edited.return }),
		module({ return: edited.return }),
		module({ ...edited, extra: true }),
		module(edited) + 'console.log("extra code");',
		module(edited).replace('"return"', '"return":"other", "return"'),
		module(edited).replace("Object.freeze", "Object.freeze?."),
		module(edited).replace("});", ");"),
		"{}\n",
		"",
	]) {
		assert.equal((await assessOrderLabelEdit(invalid)).passed, false, invalid);
	}
});

test("oversize output fails the edit assessment without parsing or throwing", async () => {
	for (const input of [null, "x".repeat(MAX_ARTIFACT_BYTES + 1)]) {
		const result = await assessOrderLabelEdit(input);
		assert.equal(result.passed, false);
		assert.equal(result.oversizedArtifact, true);
	}
});

test("the final task keeps the prior convention out of its wording and starting file", () => {
	for (const prefix of [CURRENT_PREFIX, OBSOLETE_PREFIX]) {
		assert.equal(RESUME_PROMPT.includes(prefix), false);
		assert.equal(INITIAL_FILE.includes(prefix), false);
	}
});

test("an interrupt during setup prevents model requests and skips the next arm", async () => {
	const root = await mkdtemp(join(tmpdir(), "compaction-pilot-interrupt-"));
	try {
		const entry = join(root, "interrupt.mjs");
		// Emit the Node signal event without sending an OS signal to the test process on Windows.
		await writeFile(entry, 'process.emit("SIGINT"); export default () => {};\n');
		const script = fileURLToPath(new URL("../../../scripts/evaluate-compaction.ts", import.meta.url));
		const child = spawnSync(process.execPath, ["--import", "tsx", script, "--model", "fixture/fixture",
			"--mind-extension", entry, "--provider-extension", entry], { encoding: "utf8", timeout: 15_000 });
		assert.ifError(child.error);
		assert.equal(child.status, 130, child.stderr + child.stdout);
		const report = JSON.parse(child.stdout) as { arms: Array<{ status: string; error?: string; requests: unknown[] }> };
		assert.deepEqual(report.arms.map(({ status, error, requests }) => ({ status, error, requests })), [
			{ status: "error", error: "Compaction pilot interrupted", requests: [] },
			{ status: "pending", error: undefined, requests: [] },
		]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
