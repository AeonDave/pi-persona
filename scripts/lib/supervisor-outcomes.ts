export interface OutcomeCase {
	id: "independent" | "serial";
	prompt: string;
	files: Record<string, string>;
	required: string[];
	expected: string;
}

function makeOutcome(id: OutcomeCase["id"], job: string, files: Record<string, string>, figures: Record<string, number>, preliminary: number): OutcomeCase {
	const required = Object.keys(files);
	const summary = figures.total === preliminary ? "match" : "mismatch";
	const fields = Object.keys(figures).join(", ");
	return {
		id, files, required,
		prompt: `${job}
Read these files: ${required.join(", ")}. Apply the rules in the records, not the preliminary note. Compare your computed total with the note.
Return only one key=value line per field: ${fields}, summary, sources. Use nonnegative base-10 integers without leading zeros for the figures, match or mismatch for summary, and a comma-separated list of the relevant filenames for sources. Cite the records and the note using their exact filenames.`,
		expected: [...Object.entries(figures).map(([key, value]) => `${key}=${value}`), `summary=${summary}`, `sources=${required.join(",")}`].join("\n"),
	};
}

export function outcomeCases(seed: number): OutcomeCase[] {
	// Two record sets crossed with matching and stale notes (the two low bits).
	const extra = (seed & 1) * 3;
	const stale = (seed & 2) === 0;
	const tickets = 143 + 8 * extra, stalls = 55 + extra, gifts = 62;
	const revenue = tickets + stalls + gifts;
	const draftRevenue = revenue + (stale ? 24 : 0); // Includes refunded adult tickets.
	const usable = 86 + 2 * extra;
	const packed = Math.floor((usable - 12) / 6), cleared = packed - 3;
	const packs = cleared * 6;
	const draftPacks = stale ? packed * 6 : packs; // Ignores active carrier holds.
	return [
		makeOutcome("independent", "Close out a book fair fundraiser. Report net credits from tickets, stalls and gifts separately, and total net credits across all three.", {
			"tickets.txt": `Ticket settlement: Count only paid tickets. Adult tickets earn 8 credits each; youth tickets earn 5.
status,type,count
paid,adult,${11 + extra}
paid,youth,7
refunded,adult,3
pending,youth,6
paid,youth,4`,
			"stalls.txt": `Stall settlement: Count only confirmed stalls. For each, subtract the credit from the fee, with a minimum net of zero.
status,fee,credit
confirmed,26,4
confirmed,18,0
cancelled,30,0
confirmed,10,12
confirmed,${20 + extra},5`,
			"gifts.txt": `Gift settlement: Count only cleared gifts. For each cleared gift marked yes, add a sponsor match equal to the gift amount, capped at 10 credits per gift.
status,credits,match
cleared,17,yes
cleared,8,yes
cleared,13,no
reversed,25,yes
cleared,6,no`,
			"fundraiser-note.txt": `Preliminary closeout note\nTotal net credits: ${draftRevenue}`,
		}, { tickets, stalls, gifts, total: revenue }, draftRevenue),
		makeOutcome("serial", "Close out a food pantry shipment. Report usable packs from stock, packed full cartons after pickup reservations, cleared cartons after holds and total packs in cleared cartons.", {
			"stock.txt": `Stock screening: Use released lots only. Subtract the damaged packs from each released lot's pack count.
status,packs,damaged
released,${39 + 2 * extra},3
quarantine,46,0
released,26,4
released,17,1
released,14,2`,
			"packing.txt": `Packing: Start with usable packs from stock. Set aside packs for approved pickups only, then fill cartons of 6 packs. Leave loose packs out of the shipment.
status,packs
approved,7
cancelled,14
approved,4
pending,8
approved,1`,
			"dispatch.txt": `Dispatch: Start with the full cartons from packing. Withhold cartons on active holds only. Cleared cartons retain their full pack counts.
status,cartons
active,2
released,3
pending,2
active,1
released,1`,
			"pantry-note.txt": `Preliminary dispatch note\nTotal packs for shipment: ${draftPacks}`,
		}, { usable, packed, cleared, total: packs }, draftPacks),
	];
}

function parseFields(answer: string) {
	const body = answer.trim();
	const unfenced = /^```(?:text)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(body)?.[1] ?? body;
	const fields = new Map<string, string | undefined>();
	let valid = true;
	for (const line of unfenced.split(/\r?\n/)) {
		if (!line.trim()) continue;
		const [, key, value] = /^([a-z]+)\s*=\s*(.+)$/.exec(line.trim()) ?? [];
		if (!key || !value) { valid = false; continue; }
		const duplicate = fields.has(key);
		if (duplicate) valid = false;
		fields.set(key, duplicate ? undefined : value);
	}
	return { fields, valid };
}

export function scoreOutcome(fixture: OutcomeCase, answer: string, delivered: readonly string[]) {
	const { fields, valid } = parseFields(answer);
	const expected = parseFields(fixture.expected).fields;
	const sources = fields.get("sources")?.split(",").map(name => name.trim());
	const read = new Set(delivered);
	const evidence = sources !== undefined && sources.length === fixture.required.length
		&& fixture.required.every(name => sources.includes(name) && read.has(name));
	const scored = [...expected].filter(([key]) => key !== "sources");
	const wrongFields = scored.filter(([key, value]) => fields.get(key) !== value).map(([key]) => key);
	const correct = wrongFields.length === 0;
	if (!evidence) wrongFields.push("sources");
	const format = valid && fields.size === expected.size
		&& scored.every(([key]) => (key === "summary" ? /^(match|mismatch)$/ : /^(0|[1-9]\d*)$/).test(fields.get(key) ?? ""))
		&& sources !== undefined && sources.every(name => /^[a-z][a-z0-9-]*\.(txt|csv)$/.test(name));
	return { correct, evidence, format, accepted: correct && evidence && format, wrongFields };
}
