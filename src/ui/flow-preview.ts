import type { FlowSpec } from "../orchestration/flow.ts";
import { compactInlineText } from "./presentation.ts";

/** Phase order matches the authored file. Only explicit dependencies constrain execution. */
export function formatFlowPreview(flow: FlowSpec): string {
	const label = (value: string) => compactInlineText(value, { maxChars: 80 });
	const count = flow.phases.length;
	const header = `flow ${label(flow.name)} · ${count} ${count === 1 ? "phase" : "phases"} · ${flow.handoff ?? "inline"} handoff`;
	const phases = flow.phases.map((phase) => {
		const fields = [label(phase.id), label(phase.strategy)];
		if (phase.roster) fields.push(`team ${label(phase.roster)}`);
		if (phase.gate) fields.push(phase.gate === "plan" ? "plan approval checkpoint" : "approval checkpoint");
		if (phase.needs?.length) fields.push(`after ${phase.needs.map(label).join(", ")}`);
		return `  ${fields.join(" · ")}`;
	});
	return [header, ...phases].join("\n");
}
