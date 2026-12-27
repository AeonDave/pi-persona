/** Successful scripts can catch or discard rejected tools. Report only file mutation
 * statuses from the runner's final snapshot, never arguments, errors or script text.
 * Ordinals refer to edit/write start order, not file identity or completion order. */
export function mutationNotice(details: unknown): string | undefined {
	if (!details || typeof details !== "object" || !("calls" in details) || !Array.isArray(details.calls)) return;
	let position = 0;
	let issues = 0;
	const first: string[] = [];
	for (const call of details.calls) {
		if (call?.name !== "edit" && call?.name !== "write") continue;
		position++;
		if (call.status !== "error" && call.status !== "cancelled") continue;
		if (++issues <= 4) first.push(`#${position} ${call.name} ${call.status}`);
	}
	if (!issues) return;
	const rest = issues > first.length ? `, +${issues - first.length} more` : "";
	return `[pi-persona] edit/write issues (1-based start order, ${position} total): ${first.join(", ")}${rest}. Verify affected files; other changes may have landed.`;
}
