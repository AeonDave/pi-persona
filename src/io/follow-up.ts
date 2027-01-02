import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Queue one Persona message for the model; it wakes an idle session. */
export function sendPersonaFollowUp(
	pi: Pick<ExtensionAPI, "sendMessage">,
	content: string,
	customType = "pi-persona",
	details?: unknown,
): void {
	const body = customType === "pi-persona" ? content.replace(/^\[pi-persona\]\s*/, "") : content;
	pi.sendMessage(
		{ customType, content: body, display: true, ...(details === undefined ? {} : { details }) },
		{ deliverAs: "followUp", triggerTurn: true },
	);
}
