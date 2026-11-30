import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { parsePersona } from "../../../src/persona/persona.ts";

function persona(name: string) {
	const path = new URL(`../../../personas/${name}.md`, import.meta.url);
	return parsePersona(readFileSync(path, "utf8"), path.pathname)!;
}

function body(name: string): string {
	return persona(name).body.replace(/\s+/g, " ");
}

// Discover the complete bundled set so future personas cannot silently miss this contract.
const names = readdirSync(new URL("../../../personas/", import.meta.url))
	.filter((file) => file.endsWith(".md"))
	.map((file) => file.slice(0, -3))
	.sort();

for (const name of names) {
	test(`${name} has no persona-specific tool veto or invented authorization/scope policy`, () => {
		const parsed = persona(name);
		assert.equal(parsed.tools?.allow, undefined, "tool grants belong to the supplied operating context, not a persona");
		assert.equal(parsed.tools?.deny, undefined, "specialization is a default, not a tool veto");
		assert.doesNotMatch(body(name), /confirm irreversible|irreversible steps[^.]*go-ahead|production data is read-only unless|re-pin scope\/ROE|never change existing code by any route|never edit existing code or config|no edit, fix or relaxed check unless/i);
	});
}

// The user deliberately superseded the former persona-authored route/retention/approval
// contracts. These are prompt regressions, not assertions about runtime enforcement.
test("Elite inherits operating constraints and propagates them without defining its own policy classes", () => {
	const elite = body("elite");
	assert.match(elite, /scope, authorization, network, data and action constraints come from (?:the )?user\/project\/platform/i);
	assert.match(elite, /propagate supplied requirements[^.]*workers/i);
	assert.match(elite, /no extra questionnaires or approval gates/i);
	assert.match(elite, /sensitive data[^.]*loaded skills[^.]*inherited requirements/i);
	assert.doesNotMatch(elite, /LOCAL-VERIFIED|REMOTE\/HOSTED|ZERO-RETENTION|HOSTED\/LOGGING|## (?:Target egress|Evidence) is a hard boundary/i);
	assert.doesNotMatch(elite, /confirm irreversible|avoid lockout without confirmation|confirm production changes|free models stay off|controlled noise|low-observable|low-noise/i);
});

test("Elite retains route and access honesty and objective-driven incident/credential decisions", () => {
	const elite = body("elite");
	assert.match(elite, /local CLI\/process\/stdio[^.]*not proof of local target egress/i);
	assert.match(elite, /when (?:the )?(?:chosen )?route matters[^.]*verify/i);
	assert.match(elite, /(?:never assume|do not assume)[^.]*workers inherit[^.]*session[^.]*access/i);
	assert.match(elite, /credential reuse:[^.]*objective-relevant[^.]*rate-limit-aware/i);
	assert.match(elite, /live attacker activity[^.]*objective and evidence/i);
	assert.match(elite, /(?:not|never)[^.]*automatic authorization to contain/i);
	assert.doesNotMatch(elite, /discovering live attacker activity switches to response|stop offensive legs|re-pin scope\/ROE/i);
});

test("Elite retains blue custody, live oracles, and the technical purple loop without an approval gate", () => {
	const elite = body("elite");
	assert.match(elite, /known-good event end to end[^.]*source → forwarder → parser → index/i);
	assert.match(elite, /acquisition manifest: path, size, sha256, custody; analyze copies, preserve originals/i);
	assert.match(elite, /hardening:[^.]*live technique re-test, not config-only validation/i);
	assert.match(elite, /response automation[^.]*side effects[^.]*supplied operating rules/i);
	assert.match(elite, /isolate[^.]*side effects/i);
	assert.doesNotMatch(elite, /confirm or suppress automation first/i);
	assert.match(elite, /replay the original plus one variant[^.]*lookalike benign control/i);
	assert.match(elite, /verify cleanup/i);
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

test("Dev keeps verification-only requests separate from authorized repairs", () => {
	const dev = body("dev");
	assert.match(dev, /checks-only requests[^.]*directly[^.]*`verifier`[^.]*without editing/i);
	assert.match(dev, /edits[^.]*`operator`[^.]*repair[^.]*authorize changes/i);
	assert.match(dev, /preserving tests and mitigations/i);
	assert.match(dev, /reuse recorded results only when[^.]*requested checks[^.]*unchanged tree[^.]*rerun was not requested/i);
	assert.match(dev, /after relevant edits[^.]*verify the final tree/i);
	assert.match(dev, /exact command[^.]*exit status[^.]*failure output/i);
	assert.match(dev, /separately[^.]*passed[^.]*failed[^.]*skipped[^.]*unrun/i);
});
