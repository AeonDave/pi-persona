import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { posix } from "node:path";
import { test } from "node:test";
import { withParsedCodeOutline } from "../../src/tools/code-outline-parser.ts";

/** Every module a source names: imports, re-exports, `import()` and import types, read from the syntax tree. */
function specifiers(source: string, file: "a.ts" | "a.js"): Promise<string[]> {
	return withParsedCodeOutline(Buffer.from(source), file, undefined, root => {
		assert.ok(!root.hasError, "source must parse");
		// `createRequire(...)` loads a module out of sight of the import statements, whatever name reaches it.
		for (const name of root.descendantsOfType(["identifier", "property_identifier"])) {
			if (name!.text !== "createRequire") continue;
			const parent = name!.parent!;
			if (parent.type === "import_specifier" && !parent.childForFieldName("alias")) continue;
			const call = parent.type === "member_expression" ? parent.parent! : parent;
			assert.ok(call.type === "call_expression" && call.parent?.childForFieldName("property")?.text === "resolve",
				"createRequire may locate a file with createRequire(...).resolve(...), not load a module");
		}
		return root.descendantsOfType(["import_statement", "export_statement", "call_expression"]).flatMap(node => {
			const dynamic = node!.type === "call_expression";
			if (dynamic && node!.childForFieldName("function")?.type !== "import") return [];
			const target = dynamic ? node!.childForFieldName("arguments")?.namedChildren.find(part => part!.type !== "comment") : node!.childForFieldName("source");
			if (!target) return [];
			assert.ok(target.namedChildren.every(part => part!.type === "string_fragment") && /^["'`]/.test(target.text),
				`import target must be a plain string: ${target.text}`);
			return [target.text.slice(1, -1)];
		});
	});
}

/** Node erases the types, so what is left is what loads. `import { type X }` still loads its module; `import type` does not. */
async function importsOf(source: string): Promise<{ target: string; runtime: boolean }[]> {
	const runtime = new Set(await specifiers(stripTypeScriptTypes(source), "a.js"));
	return [...new Set(await specifiers(source, "a.ts"))].map(target => ({ target, runtime: runtime.has(target) }));
}

const src = new URL("../../src/", import.meta.url);
const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(file => /\.[cm]?[jt]sx?$/.test(file)).map(file => file.replaceAll("\\", "/"));
const edges = (await Promise.all(files.map(async from => (await importsOf(readFileSync(new URL(from, src), "utf8"))).map(({ target, runtime }) => {
	const local = target.startsWith(".");
	return { from, target: local ? posix.join(posix.dirname(from), target) : target, runtime, local };
})))).flat();
const show = (found: typeof edges) => found.map(({ from, target }) => `${from} -> ${target}`).sort();
const loads = new Map(files.map(file => [file, edges.filter(({ from, runtime, local }) => from === file && runtime && local).map(({ target }) => target)]));

/** The shortest chain of modules that loading `from` pulls in until one matches. */
function loadPath(from: string, matches: (module: string) => boolean): string | undefined {
	const chains = [[from]];
	const seen = new Set([from]);
	for (const chain of chains) for (const next of loads.get(chain.at(-1)!) ?? []) {
		if (matches(next)) return [...chain, next].join(" -> ");
		if (!seen.has(next)) { seen.add(next); chains.push([...chain, next]); }
	}
	return undefined;
}

test("the import reader sees every form and tells erased imports from the ones that load", async () => {
	assert.deepEqual(await importsOf([
		'import "./effect.ts";',
		"import './single-quotes.ts';",
		'import { a, type B } from "./mixed.ts";',
		'import { type C } from "./inline-type.ts";',
		'\timport d from "./indented.ts";',
		'import type { E } from "./type.ts";',
		'export * from "./star.ts";',
		'export type { F } from "./exported-type.ts";',
		'// import { no } from "./comment.ts";',
		'const text = \'import "./string.ts"\';',
		'void import("./lazy.ts").then(() => {});',
		"void import(/* lazy */ `./template.ts`);",
		'createRequire(import.meta.url).resolve("./located.wasm");',
		'type H = import("./import-type.ts").H;',
		'type I = typeof import("./typeof.ts");',
	].join("\n")), [
		{ target: "./effect.ts", runtime: true }, { target: "./single-quotes.ts", runtime: true },
		{ target: "./mixed.ts", runtime: true }, { target: "./inline-type.ts", runtime: true },
		{ target: "./indented.ts", runtime: true }, { target: "./type.ts", runtime: false },
		{ target: "./star.ts", runtime: true }, { target: "./exported-type.ts", runtime: false },
		{ target: "./lazy.ts", runtime: true }, { target: "./template.ts", runtime: true },
		{ target: "./import-type.ts", runtime: false }, { target: "./typeof.ts", runtime: false },
	]);
	await assert.rejects(importsOf("void import(name);"), /plain string/);
	for (const hidden of ['import { createRequire } from "node:module"; const require = createRequire(import.meta.url);', 'import * as Module from "node:module"; Module.createRequire(import.meta.url)("./hidden.ts");',
		'import { createRequire as load } from "node:module";', 'import { createRequire } from "node:module"; const make = createRequire;']) await assert.rejects(importsOf(hidden), /not load a module/);
	await importsOf('import * as Module from "node:module"; Module.createRequire(import.meta.url).resolve("./located.wasm");');
	assert.deepEqual(files.filter(file => !file.endsWith(".ts")), [], "the rules below read .ts modules only");
	for (const { from, target, local } of edges) if (local) assert.ok(existsSync(new URL(target, src)), `${from} imports missing ${target}`);
});

test("core depends on nothing but itself and Node, not even for types", () => {
	assert.deepEqual(show(edges.filter(({ from, target, local }) => from.startsWith("core/") &&
		!target.startsWith(local ? "core/" : "node:"))), []);
});

test("extension/ is wiring: only the entry points load it, and no module imports the factory", () => {
	const entries = new Set(["extension.ts", "bridge.ts", "project-instructions.ts"]);
	assert.deepEqual(show(edges.filter(({ from, target, runtime }) => runtime && target.startsWith("extension/") &&
		!from.startsWith("extension/") && !entries.has(from))), []);
	assert.deepEqual(show(edges.filter(({ target }) => target === "extension.ts")), []);
});

test("rendering does not load the tools it renders, not even through another module", () => {
	assert.deepEqual(files.filter(file => file.startsWith("ui/")).map(file => loadPath(file, module => module.startsWith("tools/"))).filter(Boolean), []);
});

test("modules load without import cycles", () => {
	const done = new Set<string>();
	const visit = (module: string, path: string[]): void => {
		assert.ok(!path.includes(module), `import cycle: ${[...path.slice(path.indexOf(module)), module].join(" -> ")}`);
		if (done.has(module)) return;
		for (const target of loads.get(module) ?? []) visit(target, [...path, module]);
		done.add(module);
	};
	for (const module of files) visit(module, []);
});
