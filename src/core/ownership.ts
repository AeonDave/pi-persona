/** Shared write-set overlap — used by delegate and the exocom work ledger. Pure. */
import { posix, win32 } from "node:path";

export interface WriteSetOwner {
	agent?: string;
	writeSet?: string[];
}

interface NormalizedWritePath {
	value: string;
	windows: boolean;
}

export function normalizeWritePath(raw: string): NormalizedWritePath {
	const trimmed = raw.trim();
	// Case-folding is decided PER PATH by its syntax, never by the host platform: a plan is
	// authored on one OS and may execute on another, so the overlap answer must not change
	// with the machine. Backslashes, a drive letter, or a UNC prefix mark a Windows path
	// (case-insensitive); plain slash-separated ownership names stay case-sensitive.
	const windows = trimmed.includes("\\") || /^[A-Za-z]:/.test(trimmed);
	const normalized = (windows ? win32.normalize(trimmed) : posix.normalize(trimmed)).replaceAll("\\", "/");
	const driveRoot = /^[A-Za-z]:\/$/.test(normalized);
	const value = normalized.length > 1 && normalized.endsWith("/") && !driveRoot ? normalized.slice(0, -1) : normalized;
	return { value: windows ? value.toLowerCase() : value, windows };
}

export function pathsOverlap(a: NormalizedWritePath, b: NormalizedWritePath): boolean {
	const left = a.windows || b.windows ? a.value.toLowerCase() : a.value;
	const right = a.windows || b.windows ? b.value.toLowerCase() : b.value;
	const isAncestor = (parent: string, child: string): boolean => {
		if (parent.endsWith("/")) return child.startsWith(parent);
		if (parent === ".") return !child.startsWith("/");
		return child.startsWith(`${parent}/`);
	};
	return left === right || isAncestor(left, right) || isAncestor(right, left);
}

export interface WriteSetOverlap {
	firstIndex: number;
	secondIndex: number;
	firstPath: string;
	secondPath: string;
}

/** Find equal/ancestor-descendant write-set collisions in deterministic owner/path order. */
export function findWriteSetOverlaps(tasks: readonly WriteSetOwner[]): WriteSetOverlap[] {
	const overlaps: WriteSetOverlap[] = [];
	for (let i = 0; i < tasks.length; i++) {
		const first = tasks[i];
		if (!first) continue;
		for (let j = i + 1; j < tasks.length; j++) {
			const second = tasks[j];
			if (!second) continue;
			for (const firstPath of first.writeSet ?? []) {
				if (!firstPath.trim()) continue;
				for (const secondPath of second.writeSet ?? []) {
					if (!secondPath.trim()) continue;
					if (pathsOverlap(normalizeWritePath(firstPath), normalizeWritePath(secondPath))) {
						overlaps.push({ firstIndex: i, secondIndex: j, firstPath, secondPath });
					}
				}
			}
		}
	}
	return overlaps;
}

/** A background run still classified as a potential workspace writer. */
export interface LiveWriter extends WriteSetOwner {
	id: string;
}

export type LiveWriteConflict =
	| { kind: "unowned-live"; run: LiveWriter }
	| { kind: "unowned-new"; index: number }
	| { kind: "overlap"; index: number; run: LiveWriter; newPath: string; livePath: string };

const owns = (owner: WriteSetOwner): boolean => owner.writeSet?.some((path) => path.trim()) === true;

/** Why new writers cannot start beside writers that are still running. A writer without a usable
 *  writeSet may touch anything, so it conflicts with every writer on the other side; owned writers
 *  conflict on equal or ancestor/descendant paths. New-vs-new pairs belong to the in-batch check. */
export function findLiveWriteConflicts(newWriters: readonly WriteSetOwner[], live: readonly LiveWriter[]): LiveWriteConflict[] {
	if (newWriters.length === 0 || live.length === 0) return [];
	const conflicts: LiveWriteConflict[] = [];
	for (const run of live) if (!owns(run)) conflicts.push({ kind: "unowned-live", run });
	newWriters.forEach((writer, index) => {
		if (!owns(writer)) conflicts.push({ kind: "unowned-new", index });
	});
	newWriters.forEach((writer, index) => {
		if (!owns(writer)) return;
		for (const run of live) {
			const overlap = findWriteSetOverlaps([writer, run])[0];
			if (overlap) conflicts.push({ kind: "overlap", index, run, newPath: overlap.firstPath, livePath: overlap.secondPath });
		}
	});
	return conflicts;
}

/** Undefined when the path is a repository-relative ownership name; otherwise a reason. */
export function writeSetPathError(path: string): string | undefined {
	if (typeof path !== "string" || !path.trim()) return "empty writeSet path";
	const raw = path.trim();
	const slash = raw.replaceAll("\\", "/");
	const normalized = posix.normalize(slash);
	// A drive-relative path (C:foo or C:) is not absolute, but resolves against a drive's
	// current directory on Windows and cannot name repository-relative ownership.
	if (/^[A-Za-z]:/.test(raw) || posix.isAbsolute(slash) || win32.isAbsolute(raw) || normalized === ".." || normalized.startsWith("../")) {
		return 'outside the repository-relative ownership namespace; name actual repository paths ("." only for the whole repository). For temp-only work omit writeSet and run the writer alone';
	}
	// Overlap is literal segment comparison, so `src/*.ts` would look disjoint from `src/index.ts`.
	// Only `*` and `?`: brackets and braces are legitimate file names (`app/[id]/page.tsx`).
	if (/[*?]/.test(raw)) return "a wildcard pattern; list exact files or directories";
	return undefined;
}

/** Return an actionable error for a parallel write-set collision; undefined means safe to spawn.
 *  Lives here so strategies and tools can depend on ownership without importing each other. */
export function validateParallelWriteSets(tasks: readonly WriteSetOwner[]): string | undefined {
	for (const [index, task] of tasks.entries()) {
		for (const path of task.writeSet ?? []) {
			const err = writeSetPathError(path);
			if (!err) continue;
			if (err.startsWith("empty")) {
				return `delegate: task[${index}] ("${task.agent}") has an empty writeSet path; remove it or provide a repository-relative path.`;
			}
			return `delegate: task[${index}] ("${task.agent}") writeSet path "${path}" is ${err}.`;
		}
	}
	const overlap = findWriteSetOverlaps(tasks)[0];
	if (!overlap) return undefined;
	const first = tasks[overlap.firstIndex];
	const second = tasks[overlap.secondIndex];
	return (
		`delegate: parallel writeSet overlap between task[${overlap.firstIndex}] ("${first?.agent ?? "?"}") ` +
		`path "${overlap.firstPath}" and task[${overlap.secondIndex}] ("${second?.agent ?? "?"}") ` +
		`path "${overlap.secondPath}". Split the paths, serialize these tasks, or remove the overlap before spawning.`
	);
}
