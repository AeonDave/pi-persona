import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { test, type TestContext } from "node:test";
import { addressesRegularInstruction, instructionsFor, resolveTarget } from "../../../src/project-instructions/files.ts";

function tempDirectory(t: TestContext): string {
	const directory = mkdtempSync(join(tmpdir(), "persona-instruction-scope-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return realpathSync.native(directory);
}

test("target paths can contain more than 32 missing directories", (t) => {
	const root = tempDirectory(t);
	const relative = join(...Array.from({ length: 36 }, () => "sub"), "target.ts");
	assert.equal(resolveTarget(root, root, relative), join(root, relative));
});

test("deep scopes retain every applicable file along their path", (t) => {
	const root = tempDirectory(t);
	const child = join(root, "child");
	const deep = join(child, ...Array.from({ length: 35 }, () => "sub"));
	mkdirSync(deep, { recursive: true });
	writeFileSync(join(child, "AGENTS.md"), "Parent guidance");
	writeFileSync(join(deep, "AGENTS.md"), "Deep guidance");
	assert.deepEqual(instructionsFor(root, deep).map((file) => file.path), [
		join(child, "AGENTS.md"),
		join(deep, "AGENTS.md"),
	]);
});

test("long input spellings can normalize to short, valid targets", (t) => {
	const root = tempDirectory(t);
	assert.equal(resolveTarget(root, root, "./".repeat(600) + "target.ts"), join(root, "target.ts"));
});

test("existing instruction paths can be longer than 1024 characters", (t) => {
	const root = tempDirectory(t);
	const directory = join(root, ...Array.from({ length: 12 }, () => "sub".repeat(32)));
	const target = join(directory, "AGENTS.md");
	mkdirSync(directory, { recursive: true });
	writeFileSync(target, "Nested guidance");
	assert.equal(resolveTarget(root, root, target), target);
	assert.deepEqual(instructionsFor(root, directory).map((file) => file.path), [target]);
});

test("more than four applicable guides are discovered in ancestor order", (t) => {
	const root = tempDirectory(t);
	const paths: string[] = [];
	let directory = root;
	writeFileSync(join(root, "AGENTS.md"), "Root guidance is Pi's responsibility.");
	for (let index = 0; index < 6; index++) {
		directory = join(directory, "sub");
		mkdirSync(directory);
		writeFileSync(join(directory, "AGENTS.md"), "Nested guidance");
		const selected = join(directory, index === 2 ? "AGENTS.override.md" : "AGENTS.md");
		if (index === 2) writeFileSync(selected, "Override guidance");
		paths.push(selected);
	}
	assert.deepEqual(instructionsFor(root, directory).map((file) => file.path), paths);
});

test("missing tails cannot hide an escaping or unresolved directory link", (t) => {
	const root = tempDirectory(t);
	const outside = tempDirectory(t);
	const link = join(root, "linked");
	const type = process.platform === "win32" ? "junction" : "dir";
	symlinkSync(outside, link, type);
	assert.throws(() => resolveTarget(root, root, join("linked", "missing", "target.ts")), /outside the workspace/);

	const target = join(root, "future");
	mkdirSync(target);
	const broken = join(root, "broken");
	symlinkSync(target, broken, type);
	rmdirSync(target);
	assert.throws(() => resolveTarget(root, root, join("broken", "missing", "target.ts")), /unresolved symbolic link/);
});

test("a leading @ and Unicode spaces are part of the path Pi writes", (t) => {
	const root = tempDirectory(t);
	mkdirSync(join(root, "types"));
	for (const name of [join("@types", "global.d.ts"), "会議　メモ.md", "a\u00A0b.md"]) {
		assert.equal(resolveTarget(root, root, name, "create"), join(root, name));
		assert.equal(resolveTarget(root, root, name), join(root, name), "a path that names nothing stays as written");
	}
	mkdirSync(join(root, "@types"));
	writeFileSync(join(root, "@types", "AGENTS.md"), "Type rules");
	assert.equal(resolveTarget(root, root, "@types/AGENTS.md"), join(root, "@types", "AGENTS.md"));
	assert.ok(addressesRegularInstruction(root, "@types/AGENTS.md"));
});

test("tools that need an existing entry find Pi's other spellings; write never does", (t) => {
	const root = tempDirectory(t);
	const spaced = join(root, "my docs"), curly = join(root, "l’avviso");
	for (const directory of [spaced, curly]) {
		mkdirSync(directory);
		writeFileSync(join(directory, "note.md"), "text");
	}
	assert.equal(resolveTarget(root, root, "my\u00A0docs/note.md"), join(spaced, "note.md"));
	assert.equal(resolveTarget(root, root, "l'avviso/note.md"), join(curly, "note.md"));
	assert.equal(resolveTarget(root, root, "my\u00A0docs/note.md", "create"), join(root, "my\u00A0docs", "note.md"));
	const literal = join(root, "my\u00A0docs");
	mkdirSync(literal);
	writeFileSync(join(literal, "note.md"), "text");
	assert.equal(resolveTarget(root, root, "my\u00A0docs/note.md"), join(literal, "note.md"), "an entry named as written wins");
});

test("a rooted path without a drive belongs to the process's drive, as in Pi", (t) => {
	const root = tempDirectory(t);
	const previous = process.cwd();
	process.chdir(root);
	try {
		const rooted = join(root, "widget.ts").slice(parse(root).root.length - 1);
		assert.equal(resolveTarget(process.platform === "win32" ? "Q:\\elsewhere" : "/elsewhere", root, rooted, "create"), join(root, "widget.ts"));
	} finally { process.chdir(previous); }
});
