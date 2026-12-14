/** One bounded shell command, reusing the existing process-tree lifecycle adapter. */
import type { getShellConfig } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import type { MonitorCommand, MonitorProcess } from "../core/monitor.ts";
import type { ConversationWorktree } from "../core/worktree-recovery.ts";
import { renderWorktreeVerification, VERIFICATION_DEFAULT_TIMEOUT_MS, VERIFICATION_MAX_OUTPUT_CHARS, type WorktreeVerificationResult, type WorktreeVerificationSpec } from "../core/worktree-verification.ts";
import { resolveShellCommand, startMonitorProcess } from "../monitor/process.ts";
import { captureWorktreeArtifact, type WorktreeArtifact } from "./worktree.ts";
import { verifyConversationWorktree } from "./conversation-worktree.ts";
import type { AgentResult } from "../orchestration/types.ts";

export interface VerificationTarget { dev: number; ino: number }

/** Pin directory identity before worker execution, not after potentially untrusted edits. */
export async function captureVerificationTarget(dir: string): Promise<VerificationTarget> {
	const stat = await lstat(dir);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Verification target is not an owned worktree directory");
	return { dev: stat.dev, ino: stat.ino };
}

export async function verificationTargetError(worktree: ConversationWorktree, target: VerificationTarget): Promise<string | undefined> {
	try {
		const current = await captureVerificationTarget(worktree.path);
		if (current.dev !== target.dev || current.ino !== target.ino) return "The original verification worktree directory was replaced";
		const checked = await verifyConversationWorktree(worktree, worktree.root);
		return checked.ok ? undefined : checked.error;
	} catch (error) { return `Verification worktree is unavailable: ${String(error)}`; }
}

interface VerificationDeps {
	signal?: AbortSignal;
	shellPath?: string;
	resolveShell?: typeof getShellConfig;
	start?: typeof startMonitorProcess;
}

export interface VerificationObservation {
	report: WorktreeVerificationResult;
	/** Only a clean process close proves that export may begin. Stop is best effort. */
	quiescent: boolean;
}

/** Git's --binary file headers are unindented. Hunk content has a prefix, binary
 * payload lines have no spaces. Don't infer survival from a filename or worker text. */
function retainsWorkerEdit(input: string, exported: string): boolean {
	if (input === exported) return true;
	const boundary = /(?<=\n)(?=diff --git )/;
	const patches = new Set(input.split(boundary));
	return exported.split(boundary).some((part) => part.startsWith("diff --git ") && patches.has(part));
}

function bindExport(report: WorktreeVerificationResult, baseCommit: string, input: string, artifact: WorktreeArtifact): WorktreeVerificationResult {
	if (report.status !== "passed" && report.status !== "failed") return report;
	if (!artifact.ok || !artifact.diff.trim()) {
		return report.status === "failed" ? report : { ...report, status: "error",
			reason: artifact.ok ? "No worktree changes remain after verification" : artifact.error };
	}
	const evidence = { ...report, baseCommit,
		inputPatchSha256: createHash("sha256").update(input).digest("hex"),
		exportPatchSha256: createHash("sha256").update(artifact.diff).digest("hex") };
	if (report.status === "passed" && !retainsWorkerEdit(input, artifact.diff)) {
		return { ...evidence, status: "error", reason: "No worker patch survived verification intact" };
	}
	return evidence;
}

interface VerificationGate extends VerificationDeps {
	allowed: () => boolean;
	capture?: typeof captureWorktreeArtifact;
}

/** One captured export serves both the receipt and delivery. Undefined withholds it. */
export async function applyWorktreeVerification(spec: WorktreeVerificationSpec, worktree: ConversationWorktree, target: VerificationTarget, worker: AgentResult, deps: VerificationGate): Promise<{ result: AgentResult; artifact: WorktreeArtifact | undefined }> {
	const snapshot = () => (deps.capture ?? captureWorktreeArtifact)(worktree.path, worktree.baseCommit);
	let targetError = await verificationTargetError(worktree, target);
	let artifact = !targetError && worker.sessionQuiescent === true && !deps.signal?.aborted ? await snapshot() : undefined;
	// Never let a verifier create the only change. Recheck identity and grants
	// after the asynchronous snapshot, immediately before running the command.
	if (artifact?.ok && worker.ok) targetError = await verificationTargetError(worktree, target);
	if (targetError) artifact = undefined;
	const reason = !worker.ok ? "Worker did not complete successfully"
		: worker.sessionQuiescent !== true ? "Worker may still be writing"
		: deps.signal?.aborted ? "Cancelled before verification started"
		: !deps.allowed() ? "Effective bash permission was revoked"
		: targetError;
	let report: WorktreeVerificationResult;
	if (reason || !artifact?.ok || !artifact.diff.trim()) {
		report = { command: spec.command, cwd: worktree.path, status: "skipped", output: "", outputTruncated: false, durationMs: 0,
			reason: reason ?? (artifact && !artifact.ok ? artifact.error : "No worktree changes to verify; a proposed patch is not applied") };
	} else {
		const input = artifact.diff;
		const observation = await runWorktreeVerification(spec, worktree.path, deps);
		report = observation.report;
		const changedTarget = await verificationTargetError(worktree, target);
		artifact = observation.quiescent && !changedTarget && !deps.signal?.aborted ? await snapshot() : undefined;
		if (changedTarget) report = { ...report, status: "error", reason: changedTarget };
		else if (deps.signal?.aborted && report.status === "passed") {
			report = { ...report, status: "error", reason: "Cancelled before export" };
		} else if (artifact) report = bindExport(report, worktree.baseCommit, input, artifact);
	}
	if (deps.signal?.aborted) artifact = undefined;
	if (report.reason) report = { ...report, reason: report.reason.slice(0, 1000) };
	const block = renderWorktreeVerification(report);
	// Keep runtime evidence in the retained prefix when the archive truncates verbose worker prose.
	let result: AgentResult = { ...worker, verification: report, output: worker.output.trim() ? `${block}\n\n${worker.output.trimEnd()}` : block };
	if (result.ok && report.status !== "passed") result = {
		...result, ok: false,
		failureKind: report.status === "timeout" ? "timeout" : report.status === "aborted" || deps.signal?.aborted ? "abort" : "contract",
		error: `Worktree verification ${report.status}${report.exitCode === undefined ? "" : ` (exit ${report.exitCode})`}${report.reason ? `: ${report.reason}` : ""}`,
		...(worker.sessionSaved === undefined ? {} : { sessionSaved: false }),
	};
	return { result, artifact };
}

export async function runWorktreeVerification(spec: WorktreeVerificationSpec, cwd: string, deps: VerificationDeps = {}): Promise<VerificationObservation> {
	const startedAt = Date.now();
	let output = "";
	let outputTruncated = false;
	const report = (status: WorktreeVerificationResult["status"], reason?: string, exitCode?: number): WorktreeVerificationResult => Object.freeze({
		command: spec.command, cwd, status, output, outputTruncated, durationMs: Math.max(0, Date.now() - startedAt),
		...(reason === undefined ? {} : { reason: reason.slice(0, 1000) }), ...(exitCode === undefined ? {} : { exitCode }),
	});
	if (deps.signal?.aborted) return { report: report("aborted", "Cancelled before verification started"), quiescent: true };
	let command: MonitorCommand;
	try { command = resolveShellCommand(spec.command, deps.shellPath, deps.resolveShell); }
	catch (error) { return { report: report("error", `Could not resolve verification shell: ${String(error)}`), quiescent: true }; }
	return new Promise((resolve) => {
		let settled = false;
		let process: MonitorProcess | undefined;
		let stopRequested = false;
		const append = (chunk: string): void => {
			if (settled || !chunk) return;
			const room = Math.max(0, VERIFICATION_MAX_OUTPUT_CHARS - output.length);
			output += chunk.slice(0, room);
			if (chunk.length > room) outputTruncated = true;
		};
		const finish = (status: WorktreeVerificationResult["status"], quiescent: boolean, reason?: string, exitCode?: number): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			deps.signal?.removeEventListener("abort", abort);
			if (!quiescent) {
				stopRequested = true;
				try { process?.stop(); } catch { /* retain the worktree; stopping is best effort */ }
			}
			resolve({ report: report(status, reason, exitCode), quiescent });
		};
		const abort = (): void => finish("aborted", false, "Verification cancelled; process-tree termination requested");
		const timer = setTimeout(() => finish("timeout", false, `Verification exceeded ${spec.timeoutMs ?? VERIFICATION_DEFAULT_TIMEOUT_MS} ms; process-tree termination requested`), spec.timeoutMs ?? VERIFICATION_DEFAULT_TIMEOUT_MS);
		deps.signal?.addEventListener("abort", abort, { once: true });
		if (deps.signal?.aborted) { finish("aborted", true, "Cancelled before verification started"); return; }
		try {
			process = (deps.start ?? startMonitorProcess)({
				...command,
				cwd, label: "Worktree verification", mode: "exit",
			}, {
				onStdout: append, onStderr: append,
				// A survivor may still write into the checkout, so a lingering exit cannot prove the worktree quiescent.
				onExit: (code, signal, lingering) => lingering
					? finish("error", false, "A background process still holds the command's output; the worktree is retained without export", code ?? undefined)
					: finish(code === 0 && !signal ? "passed" : "failed", !signal && code !== null, signal ? `Verification terminated by ${signal}` : undefined, code ?? undefined),
				onError: (error) => finish("error", false, error.message),
			});
			if (stopRequested) try { process.stop(); } catch { /* retained */ }
		} catch (error) { finish("error", false, String(error)); }
	});
}
