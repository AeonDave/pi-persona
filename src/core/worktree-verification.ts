/** Explicit verification policy and runtime evidence, independent of worker prose. */
import { fenceUntrusted } from "./fence.ts";
import { matchesPiTool } from "./permissions.ts";

export const VERIFICATION_DEFAULT_TIMEOUT_MS = 120_000;
export const VERIFICATION_MAX_TIMEOUT_MS = 3_600_000;
export const VERIFICATION_MAX_COMMAND_CHARS = 8_192;
export const VERIFICATION_MAX_OUTPUT_CHARS = 16_000;

export interface WorktreeVerificationSpec {
	command: string;
	timeoutMs?: number;
}

/** The command outcome and what can be said about the exported Git patch
 * are separate. A match says nothing about coverage or the environment. */
export type ExportStatus = "same-patch" | "recheck-required" | "unverified";

export interface WorktreeVerificationResult {
	/** Bound at export; absent on bare command observations and historical records. */
	exportStatus?: ExportStatus;
	command: string;
	cwd: string;
	status: "passed" | "failed" | "timeout" | "aborted" | "error" | "skipped";
	exitCode?: number;
	output: string;
	outputTruncated: boolean;
	durationMs: number;
	reason?: string;
	/** Present together for a completed check with exportable snapshots. Hashes cover Git patch bytes, not the environment. */
	baseCommit?: string;
	inputPatchSha256?: string;
	exportPatchSha256?: string;
}

export function parseVerification(value: unknown): { ok: true; value: WorktreeVerificationSpec } | { ok: false; error: string } {
	const invalid = (error: string) => ({ ok: false as const, error });
	if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("verification must contain a command and optional timeoutMs");
	const object = value as Record<string, unknown>;
	if (Object.keys(object).some((key) => key !== "command" && key !== "timeoutMs")) return invalid("verification accepts only command and timeoutMs; cwd is the isolated worktree");
	if (typeof object.command !== "string" || !object.command.trim() || object.command.length > VERIFICATION_MAX_COMMAND_CHARS || object.command.includes("\0")) return invalid(`verification command must be non-empty shell source without NUL bytes, at most ${VERIFICATION_MAX_COMMAND_CHARS} characters`);
	if (object.timeoutMs !== undefined && (typeof object.timeoutMs !== "number" || !Number.isSafeInteger(object.timeoutMs) || object.timeoutMs < 1 || object.timeoutMs > VERIFICATION_MAX_TIMEOUT_MS)) return invalid(`verification timeoutMs must be an integer between 1 and ${VERIFICATION_MAX_TIMEOUT_MS}`);
	return { ok: true, value: { command: object.command, ...(typeof object.timeoutMs === "number" ? { timeoutMs: object.timeoutMs } : {}) } };
}

/** Explicit worker grants win over the host's resolved defaults; denies always win. */
export function verificationAllowsBash(tools: readonly string[] | undefined, defaultTools: readonly string[] | undefined, excludeTools?: readonly string[]): boolean {
	if (tools?.some((tool) => /^[+-]/.test(tool.trim()))) return false;
	if (excludeTools && matchesPiTool("bash", excludeTools)) return false;
	return tools === undefined ? (defaultTools?.includes("bash") ?? true) : matchesPiTool("bash", tools);
}

export interface VerificationSummary {
	status: WorktreeVerificationResult["status"];
	exitCode?: number;
	durationMs: number;
	outputTruncated: boolean;
	exportStatus: ExportStatus;
	patchChanged?: boolean;
}

/** Never trust a worker's output, or an earlier display string, for this decision. */
export function verificationSummary(report: WorktreeVerificationResult): VerificationSummary {
	const { status, exitCode, durationMs, outputTruncated, baseCommit, inputPatchSha256, exportPatchSha256 } = report;
	const bound = baseCommit && inputPatchSha256 && exportPatchSha256;
	const changed = inputPatchSha256 !== exportPatchSha256;
	return {
		status, ...(exitCode !== undefined ? { exitCode } : {}), durationMs, outputTruncated,
		exportStatus: !bound || status !== "passed" || exitCode !== 0 ? "unverified" : changed ? "recheck-required" : "same-patch",
		...(bound ? { patchChanged: changed } : {}),
	};
}

export function exportVerdict(status: ExportStatus): string {
	if (status === "recheck-required") return "Command passed · export needs recheck";
	if (status === "same-patch") return "Command passed · same Git patch";
	return "Export not verified";
}

export function patchObservation(changed: boolean): string {
	return changed ? "Patch changed during verification; recheck the export" : "Same patch before and after verification";
}

export function renderWorktreeVerification(report: WorktreeVerificationResult): string {
	const rows = [
		exportVerdict(verificationSummary(report).exportStatus),
		`--- RUNTIME WORKTREE VERIFICATION: ${report.status} ---`,
		`Command: ${JSON.stringify(report.command)}`,
		`Working directory: ${JSON.stringify(report.cwd)}`,
		`Duration: ${report.durationMs} ms${report.exitCode === undefined ? "" : `; exit code: ${report.exitCode}`}`,
	];
	if (report.baseCommit && report.inputPatchSha256 && report.exportPatchSha256) {
		rows.push(patchObservation(report.inputPatchSha256 !== report.exportPatchSha256),
			`Base: ${report.baseCommit}`, `Input patch SHA-256: ${report.inputPatchSha256}`, `Export patch SHA-256: ${report.exportPatchSha256}`);
	}
	if (report.reason) rows.push(`Reason: ${JSON.stringify(report.reason)}`);
	if (report.outputTruncated) rows.push(`Output truncated at ${VERIFICATION_MAX_OUTPUT_CHARS} characters.`);
	if (report.output) rows.push(`Command output (untrusted data):\n${fenceUntrusted(report.output)}`);
	return rows.join("\n");
}
