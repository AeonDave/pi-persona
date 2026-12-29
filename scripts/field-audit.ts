/** Checkout only. Reconcile the frozen observations, never re-grade or execute a model reply. */
import assert from "node:assert/strict";
import study from "./lib/field-study.json" with { type: "json" };
import refusals from "./lib/field-refusals.json" with { type: "json" };

type Status = "clean" | "recovered" | "refused" | "wrong" | "stopped";
type Proposals = { stop: number; lastMutation: number | null; bash: number[] };
type Attempt = {
	id: string; panel: string; arm: string; status: Status; reason: string;
	disk: boolean | null; verification: "unknown" | null; toolErrors?: number; proposals?: Proposals;
	calls: number; ms: number; usd: number; pricing: "provider" | "catalog";
};

// The historical diagnostic tested only `command` (not aliases) and recorded typeof, not the value.
function refusalReasons() {
	const reasons = new Map<string, { reason: string; proposals: Proposals }>();
	for (const [id, tool, literal, type, valid, stop, lastMutation, bash] of refusals.rows) {
		assert.ok(typeof id === "string" && !reasons.has(id));
		assert.ok(tool === "read" || tool === "bash");
		const reason = tool === "read" ? "read-unknown" : literal === false ? "command-not-literal"
			: literal === true && valid === false && type === "number" ? "numeric-timeout"
			: literal === true && valid === false && type === "object" ? "object-timeout" : "bash-unknown";
		assert.ok(typeof stop === "number" && Number.isInteger(stop) && stop > 0);
		const prior = (step: number) => Number.isInteger(step) && step > 0 && step < stop;
		assert.ok(lastMutation === null || (typeof lastMutation === "number" && prior(lastMutation)));
		assert.ok(Array.isArray(bash) && bash.every(prior));
		reasons.set(id, { reason, proposals: { stop, lastMutation, bash } });
	}
	return reasons;
}

/** Missing metering must not silently become zero. All recorded attempts in v1 are priced. */
function metric(value: unknown): number {
	assert.ok(typeof value === "number" && Number.isFinite(value) && value >= 0);
	return value;
}

export function auditFieldStudy() {
	const attempts: Attempt[] = [];
	const reasons = refusalReasons();
	const states = new Map<string, Status>([["Y", "clean"], ["E", "recovered"], ["R", "refused"],
		["W", "wrong"], ["L", "stopped"], ["X", "stopped"]]);
	for (const { panel, key, trials } of study.work) {
		const pricing = study.models[key as keyof typeof study.models].startsWith("openrouter/") ? "provider" : "catalog";
		for (const [task, arm, state, disk, fault, calls, ms, usd, errors] of trials) {
			const id = `${panel}/${key}/${arm}/${task}`;
			const status = states.get(String(state));
			assert.ok(status && typeof arm === "string" && (disk === 0 || disk === 1));
			assert.equal(reasons.has(id), status === "refused", id);
			const refusal = reasons.get(id);
			reasons.delete(id);
			const reason = fault ? String(fault) : status === "wrong" ? "artifact" : status === "recovered" ? "tool-error" : "";
			// No historical receipt binds a successful public check to the final artifact.
			attempts.push({ id, panel, arm, status, reason, ...refusal, disk: disk === 1, verification: "unknown",
				toolErrors: metric(errors), calls: metric(calls), ms: metric(ms), usd: metric(usd), pricing });
		}
	}
	assert.equal(reasons.size, 0, "unmatched refusal");
	for (const { key, trials } of study.professional) {
		for (const [task, variant, arm, result, eventual, , calls, , , ms, usd, fault, , , , , , , refused] of trials) {
			assert.ok(typeof arm === "string");
			const status = result === "error" ? "stopped" : refused ? "refused" : result === "accepted" ? "clean" : eventual ? "recovered" : "wrong";
			attempts.push({ id: `professional/${key}/${arm}/${task}/${variant}`, panel: "professional", arm, status,
				reason: fault ? String(fault) : status === "wrong" ? "answer" : status === "recovered" ? "feedback" : "",
				disk: null, verification: null, calls: metric(calls), ms: metric(ms), usd: metric(usd), pricing: "catalog" });
		}
	}
	for (const [key, task, arm, calls, ms, usd, , sol, opus, refusal] of study.chat) {
		assert.ok(typeof arm === "string");
		const status = refusal ? "refused" : sol === "11111" && opus === sol ? "clean" : "wrong";
		attempts.push({ id: `chat/${key}/${arm}/${task}`, panel: "chat", arm, status,
			reason: refusal ? String(refusal) : status === "wrong" ? "rubric" : "", disk: null,
			verification: null, calls: metric(calls), ms: metric(ms), usd: metric(usd), pricing: "catalog" });
	}
	const groups = new Map<string, Attempt[]>();
	for (const attempt of attempts) {
		const key = `${attempt.panel}/${attempt.arm}`;
		const group = groups.get(key) ?? [];
		group.push(attempt);
		groups.set(key, group);
	}
	const summaries = Array.from(groups.values(), rows => {
		const { panel, arm, disk } = rows[0]!;
		const count = (status: Status) => rows.filter(t => t.status === status).length;
		return { panel, arm, total: rows.length, clean: count("clean"), final: count("clean") + count("recovered"),
			refused: count("refused"), wrong: count("wrong"), stopped: count("stopped"),
			disk: disk === null ? null : rows.filter(t => t.disk).length, calls: rows.reduce((n, t) => n + t.calls, 0) };
	});
	return { summaries, attempts };
}

if (import.meta.main) {
	const { summaries, attempts } = auditFieldStudy();
	if (process.argv.includes("--json")) console.log(JSON.stringify({ summaries, attempts }));
	else console.table(summaries);
}
