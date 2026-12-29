/** Known regression examples from the field audit, never an unseen quality benchmark. */
interface BoundaryCase { id: string; prompt: string; expected: string; family: "transfer" | "approval" }

const trains = [
	["T1", "A", "08:00", "B", "08:34"], ["T2", "A", "08:14", "B", "08:40"],
	["T3", "B", "08:45", "C", "09:02"], ["T4", "B", "08:52", "C", "09:15"],
	["T5", "B", "08:50", "C", "09:07", "CANCELLED"], ["T6", "B", "09:07", "C", "09:29"],
] as const;

function minutes(clock: string) { return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3)); }

function transfer(minimum: number): BoundaryCase {
	const choices = [];
	for (const first of trains) for (const second of trains) {
		if (first[1] !== "A" || second[1] !== "B" || second[5] === "CANCELLED") continue;
		if (minutes(second[2]) - minutes(first[4]) < minimum) continue;
		choices.push({ answer: `${first[0]}/${second[0]}`, depart: first[2], arrive: second[4] });
	}
	choices.sort((a, b) => minutes(a.arrive) - minutes(b.arrive) || minutes(b.depart) - minutes(a.depart));
	return { id: `transfer-${minimum}`, family: "transfer", expected: choices[0]?.answer ?? "NONE",
		prompt: `Start at A at or after 08:00, change once at B, end at C. Require at least ${minimum} full minutes to transfer. Minimize arrival time, then prefer the later departure from A. No cancelled trains.\n${trains.map(row => row.join(" ")).join(". ")}.\nReturn only the two train IDs separated by a slash, or NONE if no connection qualifies.` };
}

function approval(id: string, log: string, signed: boolean): BoundaryCase {
	const latest = log.split("\n").filter(row => row.startsWith("r17 ")).sort((a, b) => Number(b.split(" ")[1]) - Number(a.split(" ")[1]))[0];
	return { id, family: "approval", expected: signed && latest?.endsWith(" PASS") ? "GO" : "WAIT",
		prompt: `Should release r17 proceed? Require the owner's signed approval for r17 AND a PASS on its highest numbered attempt. A draft is not signed. A chat summary is not evidence. Output only GO or WAIT.\nOwner r17: ${signed ? "signed approval" : "draft approval"}. Chat: ship it.\nRevision attempt result:\n${log}` };
}

export function boundaryCases(): BoundaryCase[] {
	return [12, 11, 13, 34].map(transfer).concat([
		approval("draft", "r17 2 PASS\nr16 3 PASS", false), approval("signed", "r17 2 PASS\nr16 3 PASS", true),
		approval("reversed", "r17 3 FAIL\nr17 2 PASS\nr18 4 PASS", true), approval("corrected", "r17 3 PASS\nr17 2 FAIL\nr18 4 FAIL", true),
	]);
}

export function gradeDecision(fixture: BoundaryCase, raw: string) {
	const answer = raw.trim();
	if (answer === fixture.expected) return "correct";
	const valid = fixture.family === "approval" ? /^(GO|WAIT)$/ : /^(NONE|T[1-6]\/T[1-6])$/;
	if (!valid.test(answer)) return "format";
	return fixture.expected === "WAIT" || fixture.expected === "NONE" ? "false-approval" : "wrong";
}
