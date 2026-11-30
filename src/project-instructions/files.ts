import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_INSTRUCTION_FILES = 4;
export const MAX_INSTRUCTION_BYTES = 8 * 1024;
const MAX_DEPTH = 32;
const MAX_PATH_LENGTH = 1024;
const FILENAMES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD"] as const;

export interface InstructionFile {
	path: string;
	key: string;
	bytes: number;
	revision: string;
	problem?: string;
}

export function pathKey(path: string): string {
	return process.platform === "win32" ? path.toLowerCase() : path;
}

export function isWithin(root: string, path: string): boolean {
	const difference = relative(root, path);
	return difference !== ".." && !difference.startsWith(`..${sep}`) && !isAbsolute(difference);
}

export function displayPath(root: string, path: string): string {
	return JSON.stringify(relative(root, path).split(sep).join("/") || ".");
}

// Pi's tool path resolver is internal. Keep its input normalization at this boundary so a
// prefixed, tilde, file-URL, or Windows shell spelling cannot select a different write target.
function toolPath(cwd: string, raw: string): string {
	let path = raw.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ").replace(/^@/, "");
	if (process.platform === "win32" && !path.includes("\\")) {
		const shellDrive = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(path);
		if (shellDrive) path = `${shellDrive[1]}:\\${shellDrive[2] ?? ""}`;
	}
	if (path === "~") path = homedir();
	else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"))) path = join(homedir(), path.slice(2));
	if (path.startsWith("file://")) path = fileURLToPath(path);
	return resolve(cwd, path);
}

function isMissing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function physicalPath(path: string): string {
	const names: string[] = [];
	let directory = path;
	while (true) {
		try {
			return join(realpathSync.native(directory), ...names);
		} catch (error) {
			if (!isMissing(error) || names.length === MAX_DEPTH) throw error;
			// A broken link is different from a missing path, particularly before write creates it.
			try {
				if (lstatSync(directory).isSymbolicLink()) throw new Error("The target contains an unresolved symbolic link.");
			} catch (linkError) {
				if (!isMissing(linkError)) throw linkError;
			}
			const parent = dirname(directory);
			if (parent === directory) throw error;
			names.unshift(basename(directory));
			directory = parent;
		}
	}
}

export function resolveTarget(cwd: string, root: string, raw: string): string | undefined {
	if (raw.length > MAX_PATH_LENGTH) throw new Error("The path exceeds the nested instruction path limit.");
	const path = toolPath(cwd, raw);
	const addressedInside = isWithin(cwd, path) || isWithin(root, path);
	let resolved: string;
	try {
		resolved = physicalPath(path);
	} catch (error) {
		if (addressedInside) throw error;
		return;
	}
	if (isWithin(root, resolved)) return resolved;
	if (addressedInside) throw new Error("The target resolves outside the workspace through a symbolic link.");
	return;
}

function snapshot(path: string): InstructionFile | undefined {
	try {
		const stats = lstatSync(path, { bigint: true });
		return {
			path,
			key: pathKey(path),
			bytes: Number(stats.size),
			revision: `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`,
			...(!stats.isFile() ? { problem: "is not a regular file" }
				: stats.size > MAX_INSTRUCTION_BYTES ? { problem: `exceeds ${MAX_INSTRUCTION_BYTES} bytes` }
				: {}),
		};
	} catch (error) {
		if (!isMissing(error)) throw error;
		return;
	}
}

export function isInstructionName(path: string): boolean {
	return FILENAMES.some((name) => pathKey(name) === pathKey(basename(path)));
}

export function instructionIn(directory: string): InstructionFile | undefined {
	for (const name of FILENAMES) {
		const file = snapshot(join(directory, name));
		if (file) return file;
	}
	return;
}

/** Only descendants of the working directory are this extension's responsibility. */
export function instructionsFor(root: string, directory: string): InstructionFile[] {
	const files: InstructionFile[] = [];
	const relativeDirectory = relative(root, directory);
	if (!relativeDirectory) return files;
	const parts = relativeDirectory.split(sep);
	if (parts.length > MAX_DEPTH) throw new Error(`The workspace path exceeds ${MAX_DEPTH} directory levels.`);
	let current = root;
	for (const part of parts) {
		current = join(current, part);
		const file = instructionIn(current);
		if (!file) continue;
		files.push(file);
		if (files.length > MAX_INSTRUCTION_FILES) throw new Error(`The path inherits more than ${MAX_INSTRUCTION_FILES} nested instruction files. Consolidate the workspace instructions.`);
	}
	return files;
}
