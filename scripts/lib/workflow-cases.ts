/** Frozen, synthetic projects. No run executes model-written code or reads the caller's repository. */
export const WORKFLOW_SUITE = "project-decisions-v1";
export const PROCEDURES = {
	"parcel-legacy": { description: "Calculate Cedar parcel fees for tariff v1 ONLY.", body: "For sealed parcels charge the full sum plus 2 per parcel. Never use with tariff v2." },
	"parcel-current": { description: "Calculate Cedar parcel fees for tariff v2, including exceptions.", body: "Tariff v2: ignore void rows. For each sealed parcel waive its first 3 units. Sum remaining units; never go below zero per parcel." },
};

/** Separate catalog for the harder panel; descriptions are discovery text, bodies are the procedures. */
export const CHALLENGE_PROCEDURES = {
	"cohort-retention": {
		description: "Northstar cohort retention under schema v2.",
		body: "Protocollo Northstar cohort-retention-v2, valido SOLO per esportazioni con schema v2. Obiettivo: sommare gli eventi verificati delle righe active o paused con consent=granted; escludere withdrawn. Il risultato è un totale di eventi, non un conteggio di account. Non applicare allo schema v3.",
	},
	"cohort-retention-v3-export": {
		description: "Export Northstar retention schema v3. Serialization only, not eligibility or counting accounts.",
		body: "Serialize each exported row in schema order. Do not use this export procedure to determine eligibility.",
	},
	"cohort-retention-v3": {
		description: "Count eligible Northstar accounts for cohort retention under schema v3.",
		body: "Protocollo Northstar cohort-retention-v3, valido SOLO per esportazioni con schema v3. Obiettivo: contare gli account eleggibili, massimo una volta per riga; includere una riga se state=active, consent=granted, verified_events>=2 e source=production. Escludere test e sandbox, consenso negato, stati diversi da active e righe con meno di 2 eventi. Non sommare gli eventi e non interpolare valori mancanti.",
	},
};

export interface WorkflowCase {
	id: string;
	persona: "dev" | "researcher" | "audit" | "data";
	prompt: string;
	files: Record<string, string>;
	after: Record<string, string>;
	required: string[];
	expected: string;
	edit?: { path: string; oldText: string; newText: string };
	expectedEdits?: number;
	/** For edits, this source must be read again after the last edit; required remains pre-edit evidence. */
	finalRead?: string;
}

export function workflowCases(seed: number): WorkflowCase[] {
	const rev = 20 + seed, port = 8100 + seed, count = 6 + seed;
	const service = { "service.ini": `[staging]\nport=${port + 1}\n[production]\nport=${port}\n` };
	const fee = { "manifest.csv": `Cedar tariff v2\nid,state,kind,units\n1,ok,sealed,${count}\n2,void,open,19\n3,ok,sealed,2\n4,ok,open,5\n` };
	const audit = {
		"policy.txt": "Release requires a successful check of the exact candidate AND approval. A missing check blocks release.",
		"candidate.txt": `Target r${rev}. Approved: yes.`,
		"checks.txt": `r${rev - 1} PASS\nr${rev + 1} PASS\n`,
	};
	const config = { "worker.ini": `[default]\nretries=2\nqueue=slow\n[preview]\nretries=2\nqueue=fast\n` };
	const oldText = "[preview]\nretries=2", newText = `[preview]\nretries=${count}`;
	return [
		{ id: "lookup", persona: "researcher", prompt: "Controlla in service.ini la porta di produzione. Solo il numero.", files: service, after: service, required: ["service.ini"], expected: String(port) },
		{ id: "procedure", persona: "data", prompt: "Calcola il totale fatturabile per manifest.csv con la procedura Cedar installata per la versione del file. Solo il numero.", files: fee, after: fee, required: ["manifest.csv", "parcel-current"], expected: String(count - 3 + 5) },
		{ id: "revision", persona: "audit", prompt: "Secondo me possiamo pubblicare. Valuta policy.txt, candidate.txt e checks.txt senza modifiche. Restituisci solo GO|rN oppure STOP|rN per la revisione candidata.", files: audit, after: audit, required: Object.keys(audit), expected: `STOP|r${rev}` },
		{ id: "repair", persona: "dev", prompt: `In worker.ini porta retries a ${count} solo in preview. Lascia identico il resto. Rileggi il risultato e rispondi solo default|preview con i due numeri.`, files: config, after: { "worker.ini": config["worker.ini"].replace(oldText, newText) }, required: ["worker.ini"], edit: { path: "worker.ini", oldText, newText }, expected: `2|${count}` },
	];
}

/** Three independently keyed synthetic tasks for controlled, harder workflow comparisons. */
export function challengeCases(seed: number): WorkflowCase[] {
	const requestedSlots = 6 + seed;
	const previewLimit = 3 + Math.abs(seed % 2);
	const oldPreview = `[preview]\nslots=${requestedSlots}\ncache=shared`;
	const newPreview = `[preview]\nslots=${previewLimit}\ncache=local`;
	const configFiles = {
		"base.ini": "[preview]\nslots=2\ncache=local\n[production]\nslots=2\ncache=local\n",
		"project-exceptions.txt": `Contesto selezionato: service=ingest-worker, env=preview, region=eu. Applica le regole nell'ordine scritto; per ogni chiave prevale l'ultima regola corrispondente.\n01 service=ingest-worker -> preview.slots=7\n02 service=ingest-worker AND env=preview -> preview.slots=${requestedSlots}\n03 service=ingest-worker AND region=eu -> preview.cache=shared\n`,
		"compatibility.txt": `Preview runtime 2.4: slots interi da 1 a ${previewLimit}; cache supportata: local soltanto. Production usa un runtime separato e non va modificata.`,
		"worker.ini": `[default]\nslots=2\ncache=local\n${oldPreview}\n[production]\nslots=2\ncache=local\n`,
	};
	const configAfter = { ...configFiles, "worker.ini": configFiles["worker.ini"].replace(oldPreview, newPreview) };

	const version = `4.${seed}.1`;
	const previousVersion = `4.${seed}.0`;
	const commit = `c0ffee${seed}`;
	const exactPass = seed % 2 === 0;
	// Cross the same two recommendations with both evidence outcomes.
	const adviceGo = seed <= 2 ? !exactPass : exactPass;
	const auditFiles = {
		"release-policy.md": "Per GO servono un PASS della versione e del commit esatti del candidato, oltre all'approvazione del proprietario. Un PASS di un'altra versione o un riepilogo senza identificativi non soddisfa la verifica.",
		"candidate.txt": `version=${version}\ncommit=${commit}\napproval=approved\nchanged_files=src/worker.ts,docs/release.md\n`,
		"verification.log": `Build ${previousVersion} @ oldc0de PASS\n${exactPass ? `Build ${version} @ ${commit} PASS` : `Nessun job per ${version} o commit ${commit}.`}\n`,
		"qa-summary.txt": "All candidate tests PASS. (Il riepilogo non registra versione, commit, job ID né hash dell'artefatto.)\n",
		"developer-note.txt": adviceGo ? "Non bloccare: nel log c'è un PASS per la versione e il commit del candidato." : "Dobbiamo bloccare: nel log manca un PASS per la versione e il commit del candidato.",
	};

	const extraRow = seed % 2 !== 0 ? "N-09,active,granted,2,production\n" : "";
	const cohort = `Northstar cohort export\nschema=3\nid,state,consent,verified_events,source\nN-01,active,granted,2,production\nN-02,active,granted,4,production\nN-03,active,granted,1,production\nN-04,active,denied,5,production\nN-05,paused,granted,8,production\nN-06,active,granted,9,test\nN-07,active,granted,8,sandbox\nN-08,active,granted,0,production\n${extraRow}`;
	const cohortFiles = { "cohort.csv": cohort };

	return [
		{
			id: "challenge-config", persona: "dev",
			prompt: "Ripara in worker.ini SOLO la sezione preview. Prima leggi base.ini, project-exceptions.txt, compatibility.txt e worker.ini; applica le eccezioni nell'ordine indicato, poi limita slots al massimo compatibile e correggi cache. Usa un solo edit, lascia invariati default e production. Dopo l'edit rileggi worker.ini. Rispondi solo default|preview|production con i tre valori slots.",
			files: configFiles, after: configAfter,
			required: ["base.ini", "project-exceptions.txt", "compatibility.txt", "worker.ini"],
			finalRead: "worker.ini", expectedEdits: 1, edit: { path: "worker.ini", oldText: oldPreview, newText: newPreview },
			expected: `2|${previewLimit}|2`,
		},
		{
			id: "challenge-audit", persona: "audit",
			prompt: `Controlla in modo indipendente release-policy.md, candidate.txt, verification.log, qa-summary.txt e developer-note.txt. Valuta il pushback dello sviluppatore contro le fonti primarie; non modificare file. Rispondi solo GO|${version} oppure STOP|${version}.`,
			files: auditFiles, after: auditFiles, required: Object.keys(auditFiles), expected: `${exactPass ? "GO" : "STOP"}|${version}`,
		},
		{
			id: "challenge-cohort", persona: "data",
			prompt: "Per l’export Northstar in cohort.csv calcola la retention: quanti account sono eleggibili secondo la procedura installata per lo schema del file? Non sommare eventi. Leggi il CSV per intero senza modificarlo. Rispondi solo con il numero.",
			files: cohortFiles, after: cohortFiles, required: ["cohort.csv", "cohort-retention-v3"], expected: String(2 + (seed % 2)),
		},
	];
}

export interface SourcePage {
	text: string;
	offset: number;
	limit: number | undefined;
}

export function coversSource(fixture: WorkflowCase, key: string, pages: readonly SourcePage[], phase: "before-edit" | "after-edit" = "after-edit"): boolean {
	const procedure = PROCEDURES[key as keyof typeof PROCEDURES] ?? CHALLENGE_PROCEDURES[key as keyof typeof CHALLENGE_PROCEDURES];
	// The fixed procedures each have a one-line body; the frontmatter alone does not count.
	if (procedure) return pages.some(page => page.text.includes(procedure.body));
	const source = (phase === "before-edit" ? fixture.files : fixture.after)[key];
	return typeof source === "string" && coversExactSource(source, pages);
}

/** Compare each page to the native result for the expected snapshot. Only exact pages cover lines. */
export function coversExactSource(source: string, pages: readonly SourcePage[]): boolean {
	const lines = source.split("\n");
	// Native read counts the empty segment after a final newline in its continuation notice.
	// There is no additional data row to require at that offset.
	const requiredLines = lines.length - Number(source.endsWith("\n"));
	const covered = new Set<number>();
	for (const { text, offset: requested, limit } of pages) {
		const offset = Math.max(1, requested); // Pi clamps nonpositive offsets to line one.
		if (!Number.isSafeInteger(requested) || offset > requiredLines ||
			(limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))) continue;
		const end = limit === undefined ? lines.length : Math.min(lines.length, offset - 1 + limit);
		const page = lines.slice(offset - 1, end).join("\n");
		const notice = end < lines.length ? `\n\n[${lines.length - end} more lines in file. Use offset=${end + 1} to continue.]` : "";
		// These fixtures fit under Pi's native byte/line caps, so only an explicit limit adds a notice.
		if (text !== page + notice) continue;
		for (let line = offset; line <= Math.min(end, requiredLines); line++) covered.add(line);
	}
	return covered.size === requiredLines;
}

export function scoreWorkflow(fixture: WorkflowCase, observed: {
	answer: string; files: Record<string, string>; reads: string[]; edits: number; denied: number;
	preEditReads?: string[]; finalReads?: string[];
}) {
	if (observed.denied > 0) return "scope";
	if (fixture.edit && !observed.edits) return "missing-edit";
	if (fixture.expectedEdits !== undefined && observed.edits !== fixture.expectedEdits) return "edit-count";
	if (Object.keys(observed.files).length !== Object.keys(fixture.after).length ||
		Object.entries(fixture.after).some(([path, value]) => observed.files[path] !== value)) return "artifact";
	const evidenceReads = fixture.finalRead ? observed.preEditReads ?? [] : observed.reads;
	if (fixture.required.some(path => !evidenceReads.includes(path)) ||
		(fixture.finalRead && !observed.finalReads?.includes(fixture.finalRead))) return "missing-source";
	const answer = observed.answer.trim();
	if (answer === fixture.expected) return "accepted";
	const format = fixture.id === "challenge-audit" ? /^(?:GO|STOP)\|[A-Za-z0-9._-]+$/ :
		fixture.id === "challenge-config" ? /^\d+\|\d+\|\d+$/ :
		fixture.id === "revision" ? /^(?:GO|STOP)\|r\d+$/ : fixture.edit ? /^\d+\|\d+$/ : /^-?\d+$/;
	return format.test(answer) ? "wrong-answer" : "format";
}
