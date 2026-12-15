/** Scheduling facts only. Tools and MCP have already been assessed by the caller. */
interface Candidate { readonly agent: string; readonly mayWrite: boolean }
interface LiveRun { readonly id: string; readonly agent: string; readonly mutates?: boolean }
interface Task { agent: string; index: number }

export type VerificationConflict =
	| { kind: "truncated"; agents: string[]; limit: number }
	| { kind: "parallel" | "order"; tasks: Task[] }
	| { kind: "live-writer" | "live-verifier"; tasks: Task[]; live: LiveRun[] };

/** A verifier may need a shell. It still counts as a writer for ownership but
 * is not a material mutation for the purpose of sequencing its own check. */
export function freshVerificationConflict(
	requested: readonly Candidate[], running: readonly LiveRun[], verificationAgents: readonly string[],
	limit: number, concurrency: number,
): VerificationConflict | undefined {
	if (!verificationAgents.length) return undefined;
	const names = new Set(verificationAgents);
	const dropped = requested.slice(limit).filter(task => names.has(task.agent));
	if (dropped.length) return { kind: "truncated", agents: [...new Set(dropped.map(task => task.agent))], limit };

	const verifiers: Task[] = [], writers: Task[] = [];
	requested.slice(0, limit).forEach(({ agent, mayWrite }, index) => {
		if (names.has(agent)) verifiers.push({ agent, index });
		else if (mayWrite) writers.push({ agent, index });
	});
	const firstCheck = verifiers[0], lastWrite = writers.at(-1);
	if (firstCheck && lastWrite) {
		if (concurrency > 1) return { kind: "parallel", tasks: verifiers };
		if (firstCheck.index < lastWrite.index) return { kind: "order", tasks: verifiers };
	}
	if (firstCheck) {
		const live = running.filter(run => !names.has(run.agent) && run.mutates);
		if (live.length) return { kind: "live-writer", tasks: verifiers, live };
	}
	if (lastWrite) {
		const live = running.filter(run => names.has(run.agent));
		if (live.length) return { kind: "live-verifier", tasks: writers, live };
	}
	return undefined;
}
