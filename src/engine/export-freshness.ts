/** Explicit comparison of Git export bytes. Never follow a receipt's cwd or execute its command. */
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { parseWorktreeVerificationResult } from "../core/worktree-verification-record.ts";
import { exportVerdict, verificationSummary, type ExportStatus, type WorktreeVerificationResult } from "../core/worktree-verification.ts";
import { captureWorktreeArtifact, defaultGitExec, type GitExec } from "./worktree.ts";

export interface ExportComparison {
	state: "same-snapshot" | "changed" | "unknown";
	reason: string;
	exportStatus?: ExportStatus;
}

export function describeComparison(result: ExportComparison): string {
	const previous = result.exportStatus ? ` Historical: ${exportVerdict(result.exportStatus)}.` : "";
	return `Git export: ${result.state} — ${result.reason}.${previous} No check rerun; not approval.`;
}

/** Compare the CURRENT trusted workspace, at its root, to an archived Git export.
 * Two matching observations bound drift; neither is a lock or an environment check. */
export async function compareExport(
	cwd: string, receipt: WorktreeVerificationResult | undefined, current: () => boolean, git: GitExec = defaultGitExec,
): Promise<ExportComparison> {
	const unknown = (reason: string): ExportComparison => ({ state: "unknown", reason });
	const report = parseWorktreeVerificationResult(receipt);
	if (!report?.baseCommit || !report.inputPatchSha256 || !report.exportPatchSha256)
		return unknown("no complete, intact Git receipt in this session");
	const { baseCommit, exportPatchSha256 } = report;
	const { exportStatus } = verificationSummary(report);
	let unsupportedOption = false;
	try {
		if (!current() || !isAbsolute(cwd) || Object.keys(process.env).some((k) =>
			/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|SHALLOW_FILE|NAMESPACE)$/i.test(k)))
			return unknown("workspace or Git environment is not comparable");
		const root = await realpath(cwd);
		const stat = await lstat(root, { bigint: true });
		const until = performance.now() + 30_000;
		// captureWorktreeArtifact invokes Git once per untracked file. Bound
		// the entire comparison as well as each invocation's existing limits.
		let remaining = 128;
		const exec: GitExec = async (args) => {
			if (!current() || performance.now() >= until || --remaining < 0) throw new Error("comparison interrupted");
			if (args.includes("--no-index")) {
				const name = args.at(-1)!;
				if (isAbsolute(name) || name.split(/[\\/]/).includes("..") || !(await lstat(join(root, name))).isFile())
					throw new Error("incomparable untracked path");
			}
			const budget = Math.floor(until - performance.now());
			if (!current() || budget < 1) throw new Error("comparison interrupted");
			const result = await git(["--no-optional-locks", "--no-lazy-fetch", "--no-replace-objects", "-c", "core.fsmonitor=false", ...args], budget);
			if (!current() || performance.now() >= until) throw new Error("comparison interrupted");
			if (result.code === 129) unsupportedOption = true;
			return result;
		};
		const read = async (...args: string[]) => {
			const result = await exec(["-C", root, ...args]);
			if (result.code !== 0) throw new Error("git unavailable");
			return result.stdout;
		};
		const observe = async () => {
			const top = (await read("rev-parse", "--show-toplevel")).replace(/\r?\n$/, "");
			if (!isAbsolute(top) || relative(root, await realpath(top))) throw new Error("not at root");
			const head = (await read("rev-parse", "--verify", "HEAD")).trim();
			if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(head)) throw new Error("bad head");
			// Skip-worktree, assume-unchanged, submodules and unresolved merges
			// can all conceal worktree changes in an ordinary diff.
			const index = await read("ls-files", "-v", "--stage", "-z");
			if (index.split("\0").some((row) => row && !/^H (?:100644|100755|120000) [0-9a-f]+ 0\t/.test(row)))
				throw new Error("incomparable index");
			if (head !== baseCommit) return { head };
			const artifact = await captureWorktreeArtifact(root, baseCommit, exec);
			if (!artifact.ok) throw new Error("unavailable patch");
			if ((await read("rev-parse", "--verify", "HEAD")).trim() !== head) throw new Error("head moved");
			return { head, digest: createHash("sha256").update(artifact.diff).digest("hex") };
		};
		const first = await observe();
		const last = await observe();
		const resolved = await realpath(cwd);
		const end = await lstat(resolved, { bigint: true });
		if (!current() || relative(root, resolved) || stat.dev !== end.dev || stat.ino !== end.ino || first.head !== last.head || first.digest !== last.digest)
			return unknown("checkout or authority changed during comparison");
		if (last.head !== baseCommit) return { state: "changed", reason: "HEAD differs from the recorded base; recheck", exportStatus };
		return last.digest === exportPatchSha256
			? { state: "same-snapshot", reason: "current base and Git patch match the export only", exportStatus }
			: { state: "changed", reason: "current Git patch differs from the export; recheck", exportStatus };
	} catch {
		return unknown(unsupportedOption ? "Git rejected a required option; check support for --no-lazy-fetch"
			: "cannot establish a stable Git snapshot at this root");
	}
}
