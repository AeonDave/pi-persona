import type { ReviewCounts } from "../core/defects.ts";
import type { AgentNode } from "./agent-tree.ts";
import { REVIEW_GROUP_ID } from "./resource-groups.ts";

/** Oldest to newest from existing terminal retention. No live handles, reports or receipts. */
export function reviewRows(observations: readonly {
	id: string; status: "failed" | "stopped" | "done"; review: ReviewCounts;
}[]): AgentNode[] {
	if (!observations.length) return [];
	const recent = observations.toReversed();
	const rows: AgentNode[] = [{
		id: REVIEW_GROUP_ID, kind: "resource-group", parentId: undefined, label: "Recent reviews",
		status: "done", detail: `${recent.length} shown`,
	}];
	for (const { id, status, review } of recent) {
		const { checks, rounds } = review;
		const label = `${review.status} · ${rounds} round${rounds === 1 ? "" : "s"}`;
		const lines = [`Execution: ${status} · Critic: ${label}`];
		checks?.forEach(({ open, added, fixed, reopened }, i) => {
			const changes = [added && `${added} added`, fixed && `${fixed} fixed`, reopened && `${reopened} reopened`].filter(Boolean);
			lines.push([`Round ${i + 1}: ${open} open`, ...changes].join(" · "));
		});
		if (!rounds) lines.push("No review round started");
		else if (checks && checks.length < rounds) lines.push(`No valid check for round ${rounds}`);
		rows.push({
			id: `${REVIEW_GROUP_ID}:${id}`, kind: "review", parentId: REVIEW_GROUP_ID, status,
			label, detail: id, output: lines.join("\n"),
		});
	}
	return rows;
}
