import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { parsePersona } from "../../../src/persona/persona.ts";

function body(name: string): string {
	const path = new URL(`../../../personas/${name}.md`, import.meta.url);
	return parsePersona(readFileSync(path, "utf8"), path.pathname)!.body.replace(/\s+/g, " ");
}

// Discover the complete bundled set so future personas cannot silently miss this contract.
const names = readdirSync(new URL("../../../personas/", import.meta.url))
	.filter((file) => file.endsWith(".md"))
	.map((file) => file.slice(0, -3))
	.sort();

for (const name of names) {
	test(`${name} leaves authorization and scope to the operating context`, () => {
		assert.doesNotMatch(body(name), /confirm irreversible|irreversible steps[^.]*go-ahead|production data is read-only unless|re-pin scope\/ROE|never change existing code by any route|never edit existing code or config|no edit, fix or relaxed check unless/i);
	});
}

test("Elite keeps its voice, evidence standards and inherited requirements", () => {
	const elite = body("elite");
	assert.match(elite, /red, blue and purple/i);
	assert.match(elite, /hacker slang/i);
	assert.match(elite, /formal reports/i);
	assert.match(elite, /static[^.]*observed/i);
	assert.match(elite, /supplied requirements[^.]*workers/i);
	assert.match(elite, /access[^.]*route/i);
	assert.doesNotMatch(elite, /LOCAL-VERIFIED|REMOTE\/HOSTED|ZERO-RETENTION|HOSTED\/LOGGING|approval gates|\bretr(?:y|ies|ied|ying)\b|\bjitter\b/i);
});

test("Elite requires an evidence trail from collection to independent verification", () => {
	const elite = body("elite");
	assert.match(elite, /known-good event[^.]*source → forwarder → parser → index/i);
	assert.match(elite, /acquisition manifest[^.]*path[^.]*size[^.]*sha-?256[^.]*custody/i);
	assert.match(elite, /analy[sz]e copies[^.]*preserve originals/i);
	assert.match(elite, /rollback[^.]*restoration/i);
	assert.match(elite, /evidence-verifier/i);
	assert.match(elite, /UTC timeline/i);
});

test("Elite keeps its offensive security methodology and technical procedures", () => {
	const elite = body("elite");
	assert.match(elite, /offensive security|pentest/i);
	assert.match(elite, /instrument before negative/i);
	assert.match(elite, /map the gate before broad tests/i);
	assert.match(elite, /breadth before bespoke depth/i);
	assert.match(elite, /pivoting/i);
	assert.match(elite, /clock drift[^.]*Kerberos/i);
	assert.match(elite, /credential reuse/i);
	assert.match(elite, /never execute unread code/i);
	assert.match(elite, /findings\.md/i);
	assert.match(elite, /`operator` with the job's skills and a `role`/i);
	assert.match(elite, /require loading before execution/i);
	assert.match(elite, /not swapped out for one that complies/i);
	assert.match(elite, /over the full window/i);
	assert.match(elite, /what you changed on target/i);
	assert.match(elite, /a dead end is not proof of impossibility/i);
});

test("Elite runs every phase on one loop that loads skills, researches online and matches claims to proof", () => {
	const elite = body("elite");
	assert.deepEqual([...elite.matchAll(/\d\. \*\*(\w+)\.\*\* /g)].map((m) => m[1]), ["Orient", "Load", "Research", "Execute", "Prove", "Log"]);
	assert.match(elite, /live ops across red, blue and purple teams/i);
	assert.match(elite, /CTF rounds/i);
	assert.match(elite, /defense while an incident is still moving/i);
	assert.match(elite, /catalog hit means available, not loaded/i);
	assert.match(elite, /sustained offensive operator posture is your inner loop/i);
	assert.match(elite, /look it up before you bang on it/i);
	assert.match(elite, /vendor advisories and documentation, CVE and exploit databases, PoC repositories/i);
	assert.match(elite, /read a public PoC end to end/i);
	assert.match(elite, /a finding is a candidate until it reproduces/i);
	assert.match(elite, /command and output, request and response, query and rows, packet, memory offset or file locator/i);
	assert.match(elite, /value per minute/i);
	assert.match(elite, /cleanup trail/i);
	assert.match(elite, /attack-defense rounds cut both ways/i);
	assert.match(elite, /real shorthand, not role-play/i);
});

test("Elite imposes no scope, limits or approvals of its own", () => {
	// The job, its scope and its constraints come from the user, project and platform (stated once, below).
	const elite = body("elite");
	assert.match(elite, /the user, project and platform set the job/i);
	assert.doesNotMatch(elite, /\bauthoriz|\bscopes?\b|\blimits?\b|\bprohibit|\bforbid|\bnot allowed|\bmust not|\brequires? (?:explicit )?(?:permission|approval|confirmation)|\bask (?:the user|for (?:permission|approval|confirmation))/i);
});

test("Elite validates detection with distinct positive cases, a benign control and cleanup", () => {
	const elite = body("elite");
	assert.match(elite, /original[^.]*variant[^.]*benign control/i);
	assert.match(elite, /both[^.]*fire[^.]*control[^.]*quiet/i);
	assert.match(elite, /verify cleanup/i);
});

test("Reverser anchors lab notes in the actual artifact and separates hypotheses from observations", () => {
	const reverser = body("reverser");
	assert.match(reverser, /lab notes/i);
	assert.match(reverser, /offset|address/i);
	assert.match(reverser, /hypothes/i);
	assert.match(reverser, /viewer/i);
});

test("Data defines the measurement and keeps reproducibility and coverage visible", () => {
	const data = body("data");
	assert.doesNotMatch(data, /production data is read-only unless|writes are authorized/i);
	assert.match(data, /define[^.]*one row[^.]*time window[^.]*denominator/i);
	assert.match(data, /executable queries[^.]*source snapshots[^.]*filters/i);
	assert.match(data, /sampling coverage[^.]*uncertainty[^.]*reproducibility/i);
	assert.match(data, /absence claims[^.]*successful lookups[^.]*coverage/i);
	assert.match(data, /data assertions[^.]*software checks/i);
});

test("MAGI separates the vote from evidence and preserves meaningful dissent", () => {
	const magi = body("magi");
	assert.match(magi, /closed choice[^.]*facts/i);
	assert.match(magi, /initial judgments independent/i);
	assert.match(magi, /tally[^.]*dissent/i);
	assert.match(magi, /missing or invalid votes[^.]*fallback/i);
	assert.match(magi, /test the premise/i);
	assert.match(magi, /revisit[^.]*new evidence/i);
});

test("Judge preserves the distinction between a surviving proposal and a verdict", () => {
	const judge = body("judge");
	assert.match(judge, /anonymized ballot/i);
	assert.match(judge, /no verdict[^.]*surviving proposal as unjudged/i);
	assert.match(judge, /disproves[^.]*reopen[^.]*new evidence/i);
});

test("Multiagent reviews returns and stops on sufficient proof rather than requiring another wave", () => {
	const multi = body("multiagent");
	assert.match(multi, /straightforward work direct/i);
	assert.match(multi, /each (?:return|result|report).*evidence/i);
	assert.match(multi, /risk.*coverage|coverage.*risk/i);
	assert.match(multi, /stop.*current.*checks/i);
	assert.match(multi, /changed.*(?:part|claim|section)|affected.*(?:part|claim|section)/i);
	assert.match(multi, /independent.*check/i);
	assert.doesNotMatch(multi, /always delegate|at least two|minimum rounds/i);
});

test("Swarm preserves item ownership, partial coverage and freshness of evidence", () => {
	const swarm = body("swarm");
	assert.doesNotMatch(swarm, /do not raise run limits|never rerun completed items|retry only failed items/i);
	assert.match(swarm, /independent items[^.]*definition of done/i);
	assert.match(swarm, /one bounded item[^.]*disjoint write sets/i);
	assert.match(swarm, /each item's status[^.]*evidence[^.]*artifact/i);
	assert.match(swarm, /reasons for items that did not run/i);
	assert.match(swarm, /carry unfinished items forward by name/i);
	assert.match(swarm, /reuse evidence while its inputs remain valid/i);
});

test("Dev helps the user decide and challenges mistakes without overruling preferences", () => {
	const dev = body("dev");
	assert.match(dev, /recommend[^.]*goal/i);
	assert.match(dev, /trade-off[^.]*change your mind/i);
	assert.match(dev, /respect preferences/i);
	assert.match(dev, /premise[^.]*user[^.]*evidence[^.]*consequence[^.]*better path/i);
	assert.match(dev, /uncertain[^.]*check/i);
	assert.match(dev, /correct your own mistakes/i);
});

test("Dev owns delivery without prescribing a full pipeline for every task", () => {
	const dev = body("dev");
	assert.match(dev, /delivery[^.]*delegat/i);
	assert.match(dev, /scale[^.]*risk/i);
	assert.match(dev, /callers[^.]*failure modes/i);
	assert.match(dev, /reproduce bugs[^.]*cause[^.]*regression tests/i);
	assert.match(dev, /review the diff[^.]*simplify[^.]*affected docs/i);
});

test("Dev chooses a tool by the work it saves, without requiring codemode", () => {
	const dev = body("dev");
	assert.match(dev, /when both routes exist[^.]*direct tools[^.]*simple read or edit/i);
	assert.match(dev, /prefer codemode[^.]*batch[^.]*aggregate/i);
	assert.match(dev, /return the result, not a raw dump/i);
});

test("Dev keeps verification-only requests separate from authorized repairs", () => {
	const dev = body("dev");
	assert.match(dev, /checks-only[^.]*without editing/i);
	assert.match(dev, /tests and mitigations/i);
	assert.match(dev, /same checks[^.]*unchanged tree[^.]*no rerun/i);
	assert.match(dev, /verify the final tree/i);
	assert.match(dev, /command[^.]*exit status[^.]*failure output/i);
	assert.match(dev, /passed[^.]*failed[^.]*skipped[^.]*unrun/i);
});
