import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";

// One scripted model for both roles. The supervisor launches a worker and a script, then ends its turn;
// each keeps a shell appending to its own file in CRASH_TICKS, so the test can see what outlives Pi.
export default function (pi) {
	const faux = fauxProvider({ provider: "crash-test", models: [{ id: "local" }] });
	// One line of output once the supervisor is gone: writing it to a closed pipe must not cost the worker its cleanup.
	const tick = (name) => `for i in $(seq 1 200); do echo x >> "$CRASH_TICKS/${name}"; if [ -e "$CRASH_TICKS/gone" ] && [ -z "$said" ]; then said=1; echo late; fi; sleep 0.2; done`;
	const reply = (context) => {
		const calls = context.messages.filter((message) => message.role === "toolResult").length;
		const asked = JSON.stringify(context.messages.filter((message) => message.role === "user"));
		if (process.env.PI_PERSONA_LEG === "1") return fauxAssistantMessage([fauxToolCall("bash", { command: tick("worker") }, { id: `worker-${calls}` })], { stopReason: "toolUse" });
		if (asked.includes("THROW") && !asked.includes("CONTINUE")) setTimeout(() => { throw new Error("deliberate crash"); }, 0);
		if (!asked.includes("LAUNCH") || calls > 0) return fauxAssistantMessage("OK");
		return fauxAssistantMessage([
			fauxToolCall("delegate", { agent: "crash-worker", task: "work" }, { id: "launch-worker" }),
			fauxToolCall("script", { action: "run", label: "ticker", code: tick("script") }, { id: "launch-script" }),
		], { stopReason: "toolUse" });
	};
	const stream = (model, context, options) => {
		faux.appendResponses([reply(context)]);
		return faux.provider.streamSimple(model, context, options);
	};
	pi.registerProvider({ ...faux.provider, stream, streamSimple: stream });
}
