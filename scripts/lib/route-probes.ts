/** Reproduce fixed intercom mistakes through the real preparer, validator and
 * registered tool. The tracker and saved-worker catalog are inert fixtures. */
import assert from "node:assert/strict";
import { contentText, fauxToolCall, validateToolArguments, type ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ToolDefinition, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import type { registerIntercomTool, IntercomToolDeps } from "../../src/tools/intercom-tool.ts";

type Register = typeof registerIntercomTool;
export async function intercomReceipts(register: Register) {
	let tool: ToolDefinition | undefined;
	const pi = {
		registerTool: (value: ToolDefinition) => { tool = value; },
		getActiveTools: () => ["intercom", "delegate"],
	} as unknown as ExtensionAPI;
	const saved = { id: "run-81", agent: "scout", status: "done", result: { sessionSaved: true } };
	register(pi, {
		tracker: { peek: (id: string) => id === saved.id ? saved : undefined, list: () => [saved] },
		conversations: { entries: () => [{ id: saved.id, label: saved.agent, available: true }] },
	} as unknown as IntercomToolDeps);
	assert.ok(tool);
	const registered = tool;
	const receipt = async (input: ToolCall["arguments"]) => {
		let args;
		try {
			const raw = registered.prepareArguments ? registered.prepareArguments(input) : input;
			args = validateToolArguments(registered, fauxToolCall("intercom", raw as ToolCall["arguments"]));
		} catch (error) {
			assert.ok(error instanceof Error && /^(?:Validation failed for tool "intercom"|intercom cannot continue workers)/.test(error.message));
			return error.message;
		}
		const result = await registered.execute("fixed", args, undefined, undefined, {} as ExtensionToolContext);
		assert.ok(result.isError || input.action === "conversations");
		return contentText(result.content);
	};
	return {
		resume: await receipt({ action: "resume", to: saved.id, message: "Check the fixtures" }),
		steer: await receipt({ action: "steer", to: saved.id, message: "Review exports" }),
		misplaced: await receipt({ action: "conversations", resume: saved.id, task: "Verify totals" }),
		missing: await receipt({ action: "result" }),
		cursor: await receipt({ action: "result", to: saved.id, cursor: 120 }),
	};
}
