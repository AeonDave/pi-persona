import { fauxProvider, fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";

// Reads `chat-input.txt` WORKER_CHAT_READS times (once by default), one read per turn, then answers.
export default function (pi) {
	const faux = fauxProvider({ provider: "worker-chat-test", models: [{ id: "local", reasoning: true }] });
	const reads = Number(process.env.WORKER_CHAT_READS ?? 1);
	const stream = (model, context, options) => {
		const task = context.messages.findLastIndex((message) => message.role === "user");
		const done = context.messages.slice(task + 1).filter((message) => message.role === "toolResult").length;
		faux.appendResponses([done >= reads
			? fauxAssistantMessage("CHAT ANSWER")
			: fauxAssistantMessage([fauxThinking("Inspect the actual file."), fauxToolCall("read", { path: "chat-input.txt" }, { id: `chat-read-${faux.state.callCount}` })], { stopReason: "toolUse" })]);
		return faux.provider.streamSimple(model, context, options);
	};
	pi.registerProvider({ ...faux.provider, stream, streamSimple: stream });
}
