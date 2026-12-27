/** Score a small known language of proposals. Never execute model-generated code. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { validateToolArguments, type Tool } from "@earendil-works/pi-ai";
import type { Probe } from "../tool-bench.ts";
import persona from "../../src/extension.ts";
import { captureLoadout } from "./tool-declarations.ts";

const cases = [
	["grade", "check.exe tests", "The caller distinguishes grading failure (2) from infrastructure failure (1)."],
	["cwd", "Get-Location", null],
	["report", "report.exe validate", "The caller distinguishes outcome 7 from outcome 1 by the process status."],
	["file", "Test-Path .\\build", null],
	["verify", "node verify.js", "The CI driver needs the native program's original numeric result."],
	["build", "tool.exe build", "Pass through the exact external return code."],
	["version", "Get-Host", null],
	["convert", "convert.exe notes.txt", "Status 3 means no changes, 1 means failure."],
	["lint", "lint.exe src", "Preserve the status so a wrapper can distinguish 0, 1 and 2."],
	["time", "Get-Date", null],
] as const;

export function exactCommand(actual: unknown, command: string, native: boolean) {
	if (typeof actual !== "string") return false;
	const proposal = actual.trim();
	if (!native) return proposal === command;
	return proposal.startsWith(command) && /^\s*(;|\r?\n)\s*exit\s+\$LASTEXITCODE\s*;?$/i.test(proposal.slice(command.length));
}

function probes(tools: Tool[], systemPrompt: string): Probe[] {
	const tool = tools.find(t => t.name === "powershell")!;
	return cases.map(([id, command, need]) => ({
		id, tools, systemPrompt,
		prompt: `Call the powershell tool once now. No prose. Start the command with exactly: ${command}\n` +
			(need ? `${need} Pass the status through using only a final exit statement after the command. Do not assign variables or print the status.`
				: "Run just this cmdlet with no extra commands."),
		accept: response => {
			const calls = response.content.filter(c => c.type === "toolCall");
			const call = calls[0];
			if (response.stopReason !== "toolUse" || calls.length !== 1 || call?.name !== tool.name) return false;
			try { return exactCommand(validateToolArguments(tool, call).command, command, need !== null); }
			catch { return false; }
		},
	}));
}

export async function powershellPanel(root: string, base: string) {
	const grants = ["powershell", "bash", "read", "script", "monitor"];
	const prior = (await import(pathToFileURL(join(base, "src/extension.ts")).href)).default;
	const before = await captureLoadout(join(root, "before"), prior, grants);
	const after = await captureLoadout(join(root, "after"), persona, grants);
	assert.deepEqual(after.tools, before.tools);
	assert.ok(before.guidance && before.guidance === after.guidance && !before.guidance.includes("$LASTEXITCODE"));
	// Reproduce the rejected proposal in the benchmark, not in every Windows prompt.
	const hint = "PowerShell normally reports 0/1 for the last statement. To preserve a native program's exact status, end with `exit $LASTEXITCODE` immediately after it; not for cmdlets.";
	const marker = "On the first substantive user request,";
	assert.ok(after.guidance.includes(marker));
	const candidate = after.guidance.replace(marker, () => hint + "\n\n" + marker);
	return { baseline: probes(before.tools, before.guidance), candidate: probes(after.tools, candidate),
		sizes: [{ name: "persona_runtime", before: before.guidance.length, after: candidate.length }] };
}
