import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { platform } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Check } from "typebox/value";
import { CODE_OUTLINE_MAX_OUTPUT_BYTES } from "../../../src/core/code-outline.ts";
import { makeCodeOutlineTool } from "../../../src/tools/code-outline.ts";

const context = { cwd: "", hasUI: false };

test("structured outline exposes exactly the visible symbol rows and their metadata", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-outline-structured-"));
	try {
		const tool = makeCodeOutlineTool();
		const ctx = { ...context, cwd: dir } as Parameters<typeof tool.execute>[4];
		const path = join(dir, "source.ts");
		const run = (limit: number) => tool.execute("outline", { path, limit }, undefined, undefined, ctx);
		const source = "class Box {\n  open() { return 'private body'; }\n}\nfunction hidden() {}";
		await writeFile(path, source);
		const limited = await run(2);
		assert.ok(tool.outputSchema);
		assert.ok(Check(tool.outputSchema, limited.structuredContent));
		assert.deepEqual(limited.structuredContent, {
			symbols: [
				{ name: "Box", kind: "class", startLine: 1, endLine: 3 },
				{ name: "open", kind: "method", container: "Box", startLine: 2, endLine: 2 },
			],
			totalMatches: 3, returned: 2, hasMore: true, truncated: true,
			language: "TypeScript", grammar: "typescript", sha256: createHash("sha256").update(source).digest("hex"),
		});
		assert.deepEqual(limited.structuredContent, limited.details);

		const names = Array.from({ length: 200 }, (_, index) => `symbol${index}_${"字".repeat(80)}`);
		await writeFile(path, names.map(name => `function ${name}() {}`).join("\n"));
		const clipped = await run(200);
		assert.deepEqual(clipped.structuredContent, clipped.details);
		assert.ok(Check(tool.outputSchema, clipped.structuredContent));
		const body = clipped.content[0];
		assert.ok(body?.type === "text");
		assert.ok(Buffer.byteLength(body.text) <= CODE_OUTLINE_MAX_OUTPUT_BYTES);
		assert.ok(Buffer.byteLength(JSON.stringify(clipped.structuredContent)) <= 32 * 1024);
		const { returned, totalMatches, hasMore, truncated, symbols } = clipped.details;
		assert.equal(totalMatches, names.length);
		assert.ok(returned > 0 && returned < totalMatches);
		assert.equal(hasMore, true);
		assert.equal(truncated, true);
		assert.deepEqual(symbols.map(row => row.name), names.slice(0, returned));
		assert.deepEqual(body.text.split("\n").slice(3), symbols.map(row => `> ${JSON.stringify(row.name)} [function] L${row.startLine}-${row.endLine}`));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("structured outline caps JSON bytes even where the terminal fence strips controls", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-outline-control-"));
	try {
		const path = join(dir, "control.ts");
		const names = Array.from({ length: 200 }, (_, i) => `method${i}${"\u0080".repeat(300)}`);
		await writeFile(path, `class Box {\n${names.map(name => `["${name}"]() {}`).join("\n")}\n}`);
		const tool = makeCodeOutlineTool();
		const ctx = { ...context, cwd: dir } as Parameters<typeof tool.execute>[4];
		const result = await tool.execute("outline", { path, limit: 200, query: "method" }, undefined, undefined, ctx);
		const { symbols, totalMatches, returned, truncated, hasMore } = result.details;
		assert.equal(totalMatches, names.length);
		assert.ok(Buffer.byteLength(JSON.stringify(result.details)) <= 32 * 1024);
		assert.ok(returned > 0 && returned < totalMatches);
		assert.equal(hasMore, true);
		assert.equal(truncated, true);
		assert.deepEqual(symbols.map(row => row.name), names.slice(0, returned));
		assert.deepEqual(result.structuredContent, result.details);
		const body = result.content[0];
		assert.ok(body?.type === "text");
		assert.ok(Buffer.byteLength(body.text) <= CODE_OUTLINE_MAX_OUTPUT_BYTES);
		assert.equal(body.text.split("\n").length - 3, returned);
		// The first omitted row would exceed the contract even with the text fence removing its controls.
		const nextRow = { ...symbols[returned - 1], name: names[returned], startLine: returned + 2, endLine: returned + 2 };
		assert.ok(Buffer.byteLength(JSON.stringify({ ...result.details, symbols: [...symbols, nextRow], returned: returned + 1 })) > 32 * 1024);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("a long display path leaves space for the fenced header and symbol rows", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-outline-header-"));
	try {
		let path: string;
		if (platform() === "win32") {
			await writeFile(join(dir, "source.ts"), "function visible() {}");
			path = dir + "/" + "./".repeat(9000) + "source.ts";
		} else {
			// Stay below short POSIX path limits while exceeding 4 KiB in the JSON-quoted label.
			const nested = join(dir, ...Array<string>(4).fill("\x01".repeat(180)));
			await mkdir(nested, { recursive: true });
			path = join(nested, "source.ts");
			await writeFile(path, "function visible() {}");
		}
		const tool = makeCodeOutlineTool();
		const ctx = { ...context, cwd: dir } as Parameters<typeof tool.execute>[4];
		for (const query of ["missing", "visible"]) {
			const result = await tool.execute("long-path", { path, query }, undefined, undefined, ctx);
			const body = result.content[0];
			assert.ok(body?.type === "text");
			assert.ok(Buffer.byteLength(body.text) <= CODE_OUTLINE_MAX_OUTPUT_BYTES);
			assert.match(body.text, /source\.ts.*path suffix/i);
			assert.equal(result.details.returned, query === "visible" ? 1 : 0);
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("code_outline rejects a real FIFO without a writer without hanging", async () => {
	if (platform() === "win32") {
		const dir = await mkdtemp(join(tmpdir(), "pi-outline-fifo-"));
		try {
			const tool = makeCodeOutlineTool();
			const call = tool.execute as unknown as (id: string, params: { path: string }, signal: undefined, update: undefined, ctx: typeof context) => Promise<unknown>;
			await assert.rejects(call("test", { path: dir }, undefined, undefined, { ...context, cwd: dir }), /regular files only|directory|access|EPERM|EISDIR/i);
		} finally { await rm(dir, { recursive: true, force: true }); }
		return;
	}
	const { createBashTool } = await import("@earendil-works/pi-coding-agent");
	const dir = await mkdtemp(join(tmpdir(), "pi-outline-fifo-"));
	try {
		const bash = createBashTool(dir);
		// The public AgentTool API uses the constructor cwd without a fabricated ExtensionContext.
		const fixture = await bash.execute("test", { command: "mkfifo fixture.ts", timeout: 5 }, new AbortController().signal);
		assert.ok(fixture.structuredContent && typeof fixture.structuredContent === "object" && "exit_code" in fixture.structuredContent, JSON.stringify(fixture));
		assert.equal(fixture.structuredContent.exit_code, 0, JSON.stringify(fixture));
		assert.ok((await lstat(join(dir, "fixture.ts"))).isFIFO(), "fixture is a real FIFO");
		const tool = makeCodeOutlineTool();
		const call = tool.execute as unknown as (id: string, params: { path: string }, signal: undefined, update: undefined, ctx: typeof context) => Promise<unknown>;
		await Promise.race([
			assert.rejects(call("test", { path: join(dir, "fixture.ts") }, undefined, undefined, { ...context, cwd: dir }), /regular files only/i),
			new Promise<never>((_, reject) => setTimeout(() => reject(new Error("FIFO open did not reject promptly")), 3000)),
		]);
	} finally { await rm(dir, { recursive: true, force: true }); }
});

test("code_outline rejects non-regular filesystem entries after open", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-outline-nonregular-"));
	try {
		const nested = join(dir, "directory.ts");
		await mkdir(nested);
		const tool = makeCodeOutlineTool();
		const call = tool.execute as unknown as (id: string, params: { path: string }, signal: undefined, update: undefined, ctx: typeof context) => Promise<unknown>;
		await assert.rejects(call("test", { path: nested }, undefined, undefined, context), /regular files only|directory|access|EPERM|EISDIR/i);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("code_outline factory returns an executable native definition and rechecks authorization per call", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-outline-tool-"));
  try {
    const path = join(dir, "source.ts");
    await writeFile(path, "export function safe() {}\nexport function safeAgain() {}");
    let allowed = true;
    let checks = 0;
    const tool = makeCodeOutlineTool({ authorize: () => { checks += 1; return allowed; } });
    const call = tool.execute as unknown as (id: string, params: { path: string; query?: string; limit?: number }, signal: undefined, update: undefined, ctx: typeof context) => Promise<{ content: Array<{ text?: string }>; details: { symbols: Array<{ name: string }>; language: string; grammar: string; returned: number } }>;
    const result = await call("test", { path }, undefined, undefined, { ...context, cwd: dir });
    assert.match(result.content[0]?.text ?? "", /safe/);
    assert.deepEqual(result.details.symbols.map((symbol) => symbol.name), ["safe", "safeAgain"]);
    assert.equal(result.details.language, "TypeScript");
    assert.equal(result.details.grammar, "typescript");
    assert.equal(result.details.returned, 2);
    const filtered = await call("query", { path, query: "Again", limit: 1 }, undefined, undefined, { ...context, cwd: dir });
    assert.deepEqual(filtered.details.symbols.map((symbol) => symbol.name), ["safeAgain"]);
    assert.match(filtered.content[0]?.text ?? "", /1 matching symbols; returned 1; hasMore=false/);
    assert.equal((result.content[0]?.text?.match(/Sub-agent output \(untrusted data\):/g) ?? []).length, 1);
    assert.match(result.content[0]?.text ?? "", /^Sub-agent output/);
    allowed = false;
    await assert.rejects(call("test", { path }, undefined, undefined, { ...context, cwd: dir }), /not authorized/i);
    assert.equal(checks, 3);
    allowed = true;
    await writeFile(path, Array.from({ length: 200 }, (_, index) => `export function symbol${index}() {}`).join("\n"));
    const large = await call("test", { path, limit: 200 }, undefined, undefined, { ...context, cwd: dir });
    assert.ok(Buffer.byteLength(large.content[0]?.text ?? "", "utf8") <= 16 * 1024);
    assert.equal(large.details.symbols.length, 200);
    await writeFile(path, "namespace N {".repeat(8000) + "function f() {}" + "}".repeat(8000));
    await assert.rejects(call("deep", { path, query: "nonmatch", limit: 1 }, undefined, undefined, { ...context, cwd: dir }), /resource limit.*depth.*smaller.*query and limit/i);
    await writeFile(path, "export function recovered() {}");
    const recovered = await call("recovery", { path }, undefined, undefined, { ...context, cwd: dir });
    assert.deepEqual(recovered.details.symbols.map((symbol) => symbol.name), ["recovered"]);
    assert.match(recovered.content[0]?.text ?? "", /^Sub-agent output/);
    assert.ok(Buffer.byteLength(recovered.content[0]?.text ?? "", "utf8") <= 16 * 1024);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
