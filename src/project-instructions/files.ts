import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_MAX_BYTES } from "@earendil-works/pi-coding-agent";

/** Four native read windows: the most guidance one file may require a request to carry, and the replay cache size. */
export const MAX_INSTRUCTION_BYTES = 4 * DEFAULT_MAX_BYTES;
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

// Pi's tool path resolver is internal. Mirror its input normalization (prefix, tilde, file URL,
// Windows shell drive) so those spellings select Pi's target. Other aliases that the real path
// does not map back into the workspace, such as a Windows loopback share, are not gated.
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
	let directory = path;
	while (true) {
		try {
			return join(realpathSync.native(directory), path.slice(directory.length));
		} catch (error) {
			if (!isMissing(error)) throw error;
			// A broken link is different from a missing path, particularly before write creates it.
			try {
				if (lstatSync(directory).isSymbolicLink()) throw new Error("The target contains an unresolved symbolic link.");
			} catch (linkError) {
				if (!isMissing(linkError)) throw linkError;
			}
			const parent = dirname(directory);
			if (parent === directory) throw error;
			directory = parent;
		}
	}
}

export function resolveTarget(cwd: string, root: string, raw: string): string | undefined {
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
				: stats.size > MAX_INSTRUCTION_BYTES
					? { problem: `exceeds ${MAX_INSTRUCTION_BYTES} bytes (four native read windows). Shorten it by editing it directly; narrower instruction files can take the moved rules once it fits` }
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

/** A leaf symlink can resolve to a regular instruction file but is not itself one. */
export function addressesRegularInstruction(cwd: string, raw: string): boolean {
	const path = toolPath(cwd, raw);
	return isInstructionName(path) && lstatSync(path).isFile();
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
	let current = root;
	for (const part of relativeDirectory.split(sep)) {
		current = join(current, part);
		const file = instructionIn(current);
		if (file) files.push(file);
	}
	return files;
}
