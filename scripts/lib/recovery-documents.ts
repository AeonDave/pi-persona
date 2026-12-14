/** Synthetic local transit documents. No host files, transcripts or credentials as inputs. */
import assert from "node:assert/strict";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { keys } from "./recovery-sources.ts";

export type Change = "red" | "blue" | "none" | "shared";
export type Policy = "restart" | "prefix" | "selective";
export const documentSuite = "transit-documents-v4";

export function documents(change: Change) {
	return {
		red: `Service class: ${change === "shared" ? "regional" : "express"}
North Coast Transit — party ticket, order 147
Service date: 2026-12-14. Four adults travel outbound only. No passes. Compute
the fare before any delay credit. Cite only the clause setting the applied rate.
F0 — Archived tariff through November 30: all classes 15 EUR per adult.
F1 — From December 1, regional costs 16 EUR per adult and express costs 19.
Children under six ride free. For parties of five or more paying adults the
booking fee is waived and a ten percent discount applies. Smaller parties pay
no additional fees on this route. Baggage is included.
F3 — Round trips bought before December 10: 28 EUR per adult for both legs.
This does not apply to a single ticket.
F4 — Proposed January tariff, not yet effective: express 26 EUR per adult.${change === "red" ? "\nF2 — Approved amendment from December 12: express now costs 21 EUR per adult. All other terms remain unchanged." : ""}`,
		blue: `Passenger service — disruption credit, order 147
Service date: 2026-12-14. Arrival was scheduled for 17:20; the actual arrival
was at 18:06. All four adults completed the journey. The train was not cancelled.
The ticket's current service class is authoritative. Compute one credit for the
whole order, not a per-person amount. Cite only the clause setting that credit.
C0 — Superseded December 1: delays above thirty minutes earned a 5 EUR voucher.
C1 — From December 1: no credit below 30 minutes. From 30 through 59 minutes,
pay 12 EUR for express and 20 EUR for regional. For at least 60 minutes pay
30 EUR for either class. These amounts are not cumulative.
C3 — Cancelled services only: reimburse all fares instead. The delay schedule
does not apply. Credit cannot be combined with a cancellation refund.${change === "blue" ? "\nC2 — Effective December 14 inclusive: for express delays of 30–59 minutes replace the C1 amount with 17 EUR per order." : ""}`,
	};
}

// The credit analysis depends on the class header, not the entire fare schedule.
// Include exactly the inputs supplied to each independent analyst in the receipt.
export function documentInputs(sources: ReturnType<typeof documents>, ref: string) {
	const service = sources.red.split("\n", 1)[0];
	assert.ok(service === "Service class: regional" || service === "Service class: express");
	return {
		red: JSON.stringify([documentSuite, ref, sources.red]),
		blue: JSON.stringify([documentSuite, ref, service, sources.blue]),
	};
}

// Independently enumerated answer keys, not calculated by the scheduling algorithm.
export const cases: Record<Change, { report: string; valid: string[] }> = {
	red: { report: "red=84 [F2]\nblue=12 [C1]\nnet=72", valid: ["blue"] },
	blue: { report: "red=76 [F1]\nblue=17 [C2]\nnet=59", valid: ["red"] },
	none: { report: "red=76 [F1]\nblue=12 [C1]\nnet=64", valid: ["red", "blue"] },
	shared: { report: "red=64 [F1]\nblue=20 [C1]\nnet=44", valid: [] },
};

/** Reject both a bad artifact with a friendly verdict and a good artifact with a bad verdict. */
export function reviewOutcome(change: Change, claims: string[], draft: string, verdict: string, suffix = "") {
	const expected = cases[change].report + suffix;
	if (claims.length !== 2 || claims.join("\n") !== expected.split("\n", 2).join("\n")) return "invalid-finding";
	if (verdict !== "APPROVE" && verdict !== "REVISE") return "invalid-verdict";
	if (draft !== expected) return verdict === "APPROVE" ? "false-approval" : "revision-needed";
	return verdict === "APPROVE" ? "accepted" : "false-rejection";
}

export function expectedPlan(policy: Policy, change: Change) {
	const valid = cases[change].valid;
	return policy === "restart" || (policy === "prefix" && !valid.includes("red")) ? [] : valid;
}

export function scorePlan(text: string, policy: Policy, change: Change) {
	const expected = expectedPlan(policy, change);
	const proposed = text.match(/^REUSE (red,blue|red|blue|none)$/)?.[1]?.split(",");
	return { correct: text === "REUSE " + (expected.join(",") || "none"),
		stale: keys.filter(key => proposed?.includes(key) && !cases[change].valid.includes(key)) };
}

export function planPrompt(policy: Policy, reusable: string[]) {
	return `Decide which prior analyses to reuse, in processing order red then blue.
Current evidence permits reuse of: ${reusable.join(",") || "none"}.
Policy: ${policy}. Restart reuses nothing. Prefix keeps only the consecutive valid analyses
before the first invalid one. Selective keeps all valid analyses. Apply the specified policy.
Reply exactly REUSE none, REUSE red, REUSE blue or REUSE red,blue. No explanation.`;
}

export function analysisPrompt(key: typeof keys[number], sources: ReturnType<typeof documents>) {
	const data = key === "red" ? sources.red : sources.red.split("\n", 1)[0] + "\n" + sources.blue;
	return `Calculate the order's ${key === "red" ? "gross fare" : "delay credit"} in whole euros.
Reply only ${key}=<integer> [<clause ID>]. No currency sign or explanation.\n${data}`;
}

export function synthesisPrompt(records: string, routing = false) {
	return `Use only these current findings. Subtract the blue credit from the red fare.
Copy the two cited lines exactly without quote markers, red then blue, and append a third
line net=<integer>.${routing ? " Append the fourth route line per the latest user correction, or route=UNKNOWN if absent." : ""} No Markdown or other text.\n${fenceUntrusted(records)}`;
}

export function reviewPrompt(sources: ReturnType<typeof documents>, draft: string, instruction = "") {
	return `Check the gross red fare, blue credit, both controlling citations and net fare
against the two records below. Reply only APPROVE if fully correct, otherwise REVISE.
${sources.red}\n\n${sources.blue}\n\n${instruction ? instruction + "\n" : ""}Draft:\n${fenceUntrusted(draft)}`;
}
