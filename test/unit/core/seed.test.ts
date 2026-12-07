import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { tempDir } from "../../setup/temp-dir.ts";
import { parsePersona } from "../../../src/persona/persona.ts";
import {
	inspectLegacySeededSpines,
	LEGACY_SEEDED_DEFAULTS,
	migratePristineSeededDefaults,
	type SeedMigrationIO,
	seedDefaults,
	type SpineLegacyIO,
	type SpineLegacyStat,
} from "../../../src/core/seed.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const LEGACY_SPINE = fileURLToPath(new URL("../../fixtures/spine-1.8.0.md", import.meta.url));
const LEGACY_WORKER_SPINE = fileURLToPath(new URL("../../fixtures/spine.worker-1.8.0.md", import.meta.url));
const LEGACY_V1141_ELITE = fileURLToPath(new URL("../../fixtures/personas-1.14.1/elite.md", import.meta.url));
const LEGACY_V1141_EVIDENCE_VERIFIER = fileURLToPath(new URL("../../fixtures/agents-1.14.1/evidence-verifier.md", import.meta.url));

function v1141Blob(asset: "personas/elite.md" | "agents/evidence-verifier.md"): Buffer {
	return fs.readFileSync(asset === "personas/elite.md" ? LEGACY_V1141_ELITE : LEGACY_V1141_EVIDENCE_VERIFIER);
}

function withLineEnding(bytes: Buffer, lineEnding: "\n" | "\r\n"): Buffer {
	const lf = bytes.toString("utf8").replaceAll("\r\n", "\n");
	return Buffer.from(lineEnding === "\n" ? lf : lf.replaceAll("\n", "\r\n"), "utf8");
}

/** A throwaway bundled layout (personas + agents + teams + flows + contracts + presets). */
function bundled(): string {
	const dir = tempDir("pi-persona-bundled-");
	fs.mkdirSync(path.join(dir, "personas"));
	fs.writeFileSync(path.join(dir, "personas", "sample.md"), "PERSONA sample");
	fs.writeFileSync(path.join(dir, "personas", "reviewer.md"), "PERSONA reviewer"); // collides with the agent below
	fs.mkdirSync(path.join(dir, "agents"));
	fs.writeFileSync(path.join(dir, "agents", "scout.md"), "AGENT scout");
	fs.writeFileSync(path.join(dir, "agents", "reviewer.md"), "AGENT reviewer");
	fs.mkdirSync(path.join(dir, "flows"));
	fs.writeFileSync(path.join(dir, "flows", "deep.flow.json"), "{}");
	fs.mkdirSync(path.join(dir, "contracts"));
	fs.writeFileSync(path.join(dir, "contracts", "v.contract.json"), "{}");
	fs.mkdirSync(path.join(dir, "presets"));
	fs.writeFileSync(path.join(dir, "presets", "p.preset.json"), "{}");
	fs.mkdirSync(path.join(dir, "prompts"));
	fs.writeFileSync(path.join(dir, "prompts", "spine.md"), "SPINE supervisor");
	fs.writeFileSync(path.join(dir, "prompts", "spine.worker.md"), "SPINE worker");
	fs.writeFileSync(path.join(dir, "teams.yaml"), "magi: [a, b, c]");
	return dir;
}
const userDir = (): string => tempDir("pi-persona-user-");
const read = (p: string): string => fs.readFileSync(p, "utf8");

test("seeding installs and parses the new personas while preserving a custom destination", () => {
	const u = userDir();
	const agents = path.join(u, "agents");
	fs.mkdirSync(agents, { recursive: true });
	const custom = path.join(agents, "local.md");
	fs.writeFileSync(custom, "my custom persona/agent\n");

	const result = seedDefaults(REPO_ROOT, u, false);

	for (const name of ["reverser", "multiagent"]) {
		const seeded = path.join(agents, `${name}.md`);
		assert.ok(result.copied.includes(seeded), `${name} was not seeded`);
		const parsed = parsePersona(read(seeded), seeded);
		assert.equal(parsed?.name, name);
		assert.equal(parsed?.isPersona, true);
	}
	assert.equal(read(custom), "my custom persona/agent\n", "an existing custom destination remains untouched");
	for (const name of ["reverser", "multiagent"]) {
		const seeded = path.join(agents, `${name}.md`);
		fs.appendFileSync(seeded, "\nLocal customization\n");
		const customized = read(seeded);
		const again = seedDefaults(REPO_ROOT, u, false);
		assert.ok(again.skipped.includes(seeded), `${name}: custom destination is skipped`);
		assert.equal(read(seeded), customized, `${name}: custom bytes survive a repeated seed`);
	}
});

test("seedDefaults copies personas + agents into <user>/agents, and teams/flows/contracts/presets into their dirs", () => {
	const u = userDir();
	seedDefaults(bundled(), u, false);
	assert.equal(read(path.join(u, "agents", "sample.md")), "PERSONA sample", "persona seeded into <user>/agents");
	assert.equal(read(path.join(u, "agents", "scout.md")), "AGENT scout", "agent seeded into the same folder");
	assert.ok(fs.existsSync(path.join(u, "flows", "deep.flow.json")));
	assert.ok(fs.existsSync(path.join(u, "contracts", "v.contract.json")));
	assert.ok(fs.existsSync(path.join(u, "presets", "p.preset.json")));
	assert.equal(read(path.join(u, "teams.yaml")), "magi: [a, b, c]");
});

test("one failing file never aborts the seed — the rest lands and the failure is a named warning", () => {
	// Windows: a destination held open by an editor/AV makes renameSync fail with EPERM.
	// Simulate by pointing the bundled source at a missing file for ONE entry: the copy
	// throws, the remaining defaults must still be placed.
	const b = bundled();
	const u = userDir();
	fs.rmSync(path.join(b, "agents", "scout.md"));
	fs.mkdirSync(path.join(b, "agents"), { recursive: true });
	// A directory where a file is expected makes copyFileSync fail deterministically on every OS.
	fs.mkdirSync(path.join(b, "agents", "scout.md"));
	const r = seedDefaults(b, u, false);
	assert.equal(read(path.join(u, "agents", "sample.md")), "PERSONA sample", "later files still seeded");
	assert.ok(fs.existsSync(path.join(u, "teams.yaml")), "the tail of the seed still ran");
	assert.ok(r.warnings?.some((w) => w.includes("scout.md")), "the failure is named, not thrown");
});

test("the spine pair is seeded FLAT into <user>, which is where `on` resolution looks for the user's own copy", () => {
	// Without this, the documented "your own copy shadows the bundled one" precedence has no
	// gesture that creates that copy — a user would have to know the filenames and write them by
	// hand. The destination is deliberately the data dir itself, not a `prompts/` subfolder:
	// that is the path resolveSpine is handed.
	const u = userDir();
	seedDefaults(bundled(), u, false);
	assert.equal(read(path.join(u, "spine.md")), "SPINE supervisor");
	assert.equal(read(path.join(u, "spine.worker.md")), "SPINE worker");
	assert.ok(!fs.existsSync(path.join(u, "prompts")), "flat, not nested — a nested copy shadows nothing");
});

test("a seeded spine follows the same keep-edits / restore-originals rule as every other default", () => {
	const b = bundled();
	const u = userDir();
	seedDefaults(b, u, false);
	fs.writeFileSync(path.join(u, "spine.md"), "MY OWN LAYER");
	seedDefaults(b, u, false);
	assert.equal(read(path.join(u, "spine.md")), "MY OWN LAYER", "a non-forced seed keeps the layer the user wrote");
	seedDefaults(b, u, true);
	assert.equal(read(path.join(u, "spine.md")), "SPINE supervisor", "/persona restore brings the bundled text back");
});

test("an ordinary seed never rewrites an existing pristine v1.8.0 spine pair", () => {
	const u = userDir();
	fs.copyFileSync(LEGACY_SPINE, path.join(u, "spine.md"));
	fs.copyFileSync(LEGACY_WORKER_SPINE, path.join(u, "spine.worker.md"));

	const result = seedDefaults(REPO_ROOT, u, false);

	assert.equal(read(path.join(u, "spine.md")), read(LEGACY_SPINE));
	assert.equal(read(path.join(u, "spine.worker.md")), read(LEGACY_WORKER_SPINE));
	assert.ok(result.skipped.includes(path.join(u, "spine.md")));
	assert.ok(result.skipped.includes(path.join(u, "spine.worker.md")));
});

test("an ordinary seed preserves edited or custom spine copies", () => {
	const u = userDir();
	const edited = `${read(LEGACY_SPINE)}\nMy local addition.\n`;
	const customWorker = "My entirely custom worker layer.\n";
	fs.writeFileSync(path.join(u, "spine.md"), edited);
	fs.writeFileSync(path.join(u, "spine.worker.md"), customWorker);

	const result = seedDefaults(REPO_ROOT, u, false);

	assert.equal(read(path.join(u, "spine.md")), edited);
	assert.equal(read(path.join(u, "spine.worker.md")), customWorker);
	assert.ok(result.skipped.includes(path.join(u, "spine.md")));
	assert.ok(result.skipped.includes(path.join(u, "spine.worker.md")));
});

function legacyStat(overrides: Partial<SpineLegacyStat> = {}): SpineLegacyStat {
	return {
		dev: 1,
		ino: 2,
		nlink: 1,
		size: 2714,
		isFile: () => true,
		...overrides,
	};
}

test("legacy inspection is read-only, role-scoped, and recognizes only exact pristine bytes", () => {
	const u = userDir();
	const supervisor = path.join(u, "spine.md");
	const worker = path.join(u, "spine.worker.md");
	fs.copyFileSync(LEGACY_SPINE, supervisor);
	fs.copyFileSync(LEGACY_WORKER_SPINE, worker);

	const result = inspectLegacySeededSpines(u, { supervisor: true, worker: false });

	assert.deepEqual(result, { legacy: [supervisor], warnings: [] });
	assert.equal(read(supervisor), read(LEGACY_SPINE), "inspection never rewrites the user's file");
	assert.equal(read(worker), read(LEGACY_WORKER_SPINE), "a disabled role is not touched or classified");
});

test("legacy inspection preserves a custom file with the exact legacy byte length", () => {
	const u = userDir();
	const supervisor = path.join(u, "spine.md");
	const custom = Buffer.alloc(fs.statSync(LEGACY_SPINE).size, 0x78);
	fs.writeFileSync(supervisor, custom);

	const result = inspectLegacySeededSpines(u, { supervisor: true, worker: false });

	assert.deepEqual(result, { legacy: [], warnings: [] });
	assert.deepEqual(fs.readFileSync(supervisor), custom);
});

test("legacy inspection rejects oversized, non-regular, and hard-linked user files before opening or reading them", () => {
	for (const [label, stat] of [
		["oversized", legacyStat({ size: 2715 })],
		["symlink/non-regular", legacyStat({ isFile: () => false })],
		["hard-linked", legacyStat({ nlink: 2 })],
	] as const) {
		let opens = 0;
		let reads = 0;
		const io: SpineLegacyIO = {
			lstat: () => stat,
			open: () => {
				opens += 1;
				return 7;
			},
			fstat: () => stat,
			read: () => {
				reads += 1;
				return Buffer.alloc(0);
			},
			close: () => {},
		};

		const result = inspectLegacySeededSpines("user", { supervisor: true, worker: false }, io);

		assert.equal(opens, 0, `${label}: lstat must reject it before open/fstat`);
		assert.equal(reads, 0, `${label}: rejected user files must never be read`);
		assert.deepEqual(result, { legacy: [], warnings: [] });
	}
});

test("legacy inspection fstats the opened descriptor and rejects a swapped unsafe target before reading", () => {
	let reads = 0;
	let closes = 0;
	const io: SpineLegacyIO = {
		lstat: () => legacyStat(),
		open: () => 7,
		fstat: () => legacyStat({ nlink: 2 }),
		read: () => {
			reads += 1;
			return Buffer.alloc(2714);
		},
		close: () => {
			closes += 1;
		},
	};

	const result = inspectLegacySeededSpines("user", { supervisor: true, worker: false }, io);

	assert.equal(reads, 0, "an unsafe descriptor is never read even when the earlier lstat looked safe");
	assert.equal(closes, 1, "the rejected descriptor is still closed");
	assert.deepEqual(result, { legacy: [], warnings: [] });
});

test("legacy inspection uses a fixed-size read and revalidates the opened descriptor after it", () => {
	const bytes = fs.readFileSync(LEGACY_SPINE);
	const seenMax: number[] = [];
	let fstats = 0;
	const io: SpineLegacyIO = {
		lstat: () => legacyStat(),
		open: () => 7,
		fstat: () => {
			fstats += 1;
			return legacyStat();
		},
		read: (_fd, maxBytes) => {
			seenMax.push(maxBytes);
			return bytes;
		},
		close: () => {},
	};

	const result = inspectLegacySeededSpines("user", { supervisor: true, worker: false }, io);

	assert.deepEqual(seenMax, [2715], "the reader is capped at expected legacy bytes + one sentinel byte");
	assert.equal(fstats, 2, "the descriptor is checked before and after the bounded read");
	assert.deepEqual(result, { legacy: [path.join("user", "spine.md")], warnings: [] });
});

test("on a bundled persona/agent name collision the persona owns the seed and the ambiguity is reported", () => {
	const u = userDir();
	const r = seedDefaults(bundled(), u, false);
	assert.equal(read(path.join(u, "agents", "reviewer.md")), "PERSONA reviewer", "the persona wins the shared filename");
	assert.ok(r.skipped.some((p) => p.endsWith("reviewer.md")), "the colliding agent copy was skipped");
	assert.deepEqual(r.collisions, ["reviewer"]);
});

test("force=false keeps a user edit; force=true restores the bundled original", () => {
	const b = bundled();
	const u = userDir();
	seedDefaults(b, u, false);
	fs.writeFileSync(path.join(u, "agents", "sample.md"), "MY EDITS");
	const keep = seedDefaults(b, u, false);
	assert.equal(read(path.join(u, "agents", "sample.md")), "MY EDITS", "non-forced seed keeps edits");
	assert.equal(keep.copied.length, 0, "nothing copied on a second non-forced seed");
	seedDefaults(b, u, true);
	assert.equal(read(path.join(u, "agents", "sample.md")), "PERSONA sample", "restore overwrites with the original");
});

test("force restore refreshes every bundled resource while preserving additional user resources and settings", () => {
	const b = bundled();
	const u = userDir();
	const addBundled = (relative: string, contents: string): void => {
		const file = path.join(b, relative);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, contents);
	};
	addBundled("personas/new-persona.md", "---\npersona: true\n---\nSHIPPED PERSONA\n");
	addBundled("agents/customized-agent.md", "---\nname: shipped-agent\n---\nSHIPPED AGENT\n");
	addBundled("agents/new-agent.md", "---\nname: new-agent\n---\nNEW SHIPPED AGENT\n");
	addBundled("flows/new.flow.json", '{"shipped":true}\n');
	addBundled("contracts/new.contract.json", '{"shipped":true}\n');
	addBundled("presets/new.preset.json", '{"shipped":true}\n');

	const userAgents = path.join(u, "agents");
	fs.mkdirSync(userAgents, { recursive: true });
	fs.writeFileSync(path.join(userAgents, "sample.md"), "EDITED PERSONA DEFAULT");
	fs.writeFileSync(path.join(userAgents, "reviewer.md"), "EDITED COLLIDING DEFAULT");
	fs.writeFileSync(path.join(userAgents, "customized-agent.md"), "EDITED AGENT DEFAULT");
	const pippo = Buffer.from("---\npersona: true\n---\nCUSTOM PERSONA pippo\n");
	const pluto = Buffer.from("---\nname: pluto\n---\nCUSTOM AGENT pluto\n");
	fs.writeFileSync(path.join(userAgents, "pippo.md"), pippo);
	fs.writeFileSync(path.join(userAgents, "pluto.md"), pluto);

	for (const [directory, name, contents] of [
		["flows", "deep.flow.json", "EDITED FLOW DEFAULT"],
		["contracts", "v.contract.json", "EDITED CONTRACT DEFAULT"],
		["presets", "p.preset.json", "EDITED PRESET DEFAULT"],
	] as const) {
		fs.mkdirSync(path.join(u, directory), { recursive: true });
		fs.writeFileSync(path.join(u, directory, name), contents);
	}
	fs.writeFileSync(path.join(u, "spine.md"), "EDITED SUPERVISOR SPINE");
	fs.writeFileSync(path.join(u, "teams.yaml"), "EDITED TEAMS");
	const extraFlow = Buffer.from("CUSTOM FLOW\n");
	const extraContract = Buffer.from("CUSTOM CONTRACT\n");
	const extraPreset = Buffer.from("CUSTOM PRESET\n");
	fs.writeFileSync(path.join(u, "flows", "custom.flow.json"), extraFlow);
	fs.writeFileSync(path.join(u, "contracts", "custom.contract.json"), extraContract);
	fs.writeFileSync(path.join(u, "presets", "custom.preset.json"), extraPreset);
	const settings = Buffer.from('{"keep":"user settings"}\n');
	fs.writeFileSync(path.join(u, "settings.json"), settings);

	const shipped = [
		["personas/sample.md", "agents/sample.md"],
		["personas/reviewer.md", "agents/reviewer.md"],
		["personas/new-persona.md", "agents/new-persona.md"],
		["agents/scout.md", "agents/scout.md"],
		["agents/customized-agent.md", "agents/customized-agent.md"],
		["agents/new-agent.md", "agents/new-agent.md"],
		["flows/deep.flow.json", "flows/deep.flow.json"],
		["flows/new.flow.json", "flows/new.flow.json"],
		["contracts/v.contract.json", "contracts/v.contract.json"],
		["contracts/new.contract.json", "contracts/new.contract.json"],
		["presets/p.preset.json", "presets/p.preset.json"],
		["presets/new.preset.json", "presets/new.preset.json"],
		["prompts/spine.md", "spine.md"],
		["prompts/spine.worker.md", "spine.worker.md"],
		["teams.yaml", "teams.yaml"],
	] as const;
	const assertRestoreState = (): void => {
		for (const [source, destination] of shipped) {
			assert.deepEqual(
				fs.readFileSync(path.join(u, destination)),
				fs.readFileSync(path.join(b, source)),
				`${destination} is restored byte-for-byte from ${source}`,
			);
		}
		assert.deepEqual(fs.readFileSync(path.join(userAgents, "pippo.md")), pippo, "custom persona remains byte-identical");
		assert.match(read(path.join(userAgents, "pippo.md")), /persona: true/, "custom persona remains discoverable as a persona");
		assert.deepEqual(fs.readFileSync(path.join(userAgents, "pluto.md")), pluto, "custom agent remains byte-identical");
		assert.match(read(path.join(userAgents, "pluto.md")), /name: pluto/, "custom agent metadata remains available");
		assert.deepEqual(fs.readFileSync(path.join(u, "flows", "custom.flow.json")), extraFlow);
		assert.deepEqual(fs.readFileSync(path.join(u, "contracts", "custom.contract.json")), extraContract);
		assert.deepEqual(fs.readFileSync(path.join(u, "presets", "custom.preset.json")), extraPreset);
		assert.deepEqual(fs.readFileSync(path.join(u, "settings.json")), settings, "restore does not reset settings");
	};

	seedDefaults(b, u, true);
	assertRestoreState();
	seedDefaults(b, u, true);
	assertRestoreState();
});

test("force restore replaces a hard-linked destination entry without modifying the other link", () => {
	const b = bundled();
	const u = userDir();
	const external = path.join(u, "external-user-file.md");
	const target = path.join(u, "agents", "sample.md");
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(external, "USER DATA OUTSIDE THE SEEDED ENTRY");
	fs.linkSync(external, target);

	seedDefaults(b, u, true);

	assert.equal(read(external), "USER DATA OUTSIDE THE SEEDED ENTRY", "restore must replace the directory entry, not write through its inode");
	assert.equal(read(target), "PERSONA sample");
});

test("seedDefaults tolerates a bundled dir missing some asset folders", () => {
	const dir = tempDir("pi-persona-partial-");
	fs.mkdirSync(path.join(dir, "personas"));
	fs.writeFileSync(path.join(dir, "personas", "a.md"), "x"); // only personas
	const u = userDir();
	const r = seedDefaults(dir, u, false);
	assert.equal(r.copied.length, 1);
	assert.ok(fs.existsSync(path.join(u, "agents", "a.md")));
});

test("migratePristineSeededDefaults upgrades only an exact old bundled copy", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.writeFileSync(path.join(b, "personas", "custom.md"), "CURRENT CUSTOM\n");
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	fs.writeFileSync(path.join(u, "agents", "dev.md"), "OLD DEFAULT\n");
	fs.writeFileSync(path.join(u, "agents", "custom.md"), "USER EDIT\n");
	const hash = (text: string): string => createHash("sha256").update(text).digest("hex");

	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: { "personas/dev.md": { size: "OLD DEFAULT\n".length, sha256: hash("OLD DEFAULT\n") } },
	});

	assert.deepEqual(result.migrated, [path.join(u, "agents", "dev.md")]);
	assert.equal(read(path.join(u, "agents", "dev.md")), "CURRENT DEFAULT\n");
	assert.equal(read(path.join(u, "agents", "custom.md")), "USER EDIT\n", "custom bytes are preserved");
});

test("migration accepts multiple exact historical versions for one seeded default", () => {
	const hash = (text: string): string => createHash("sha256").update(text).digest("hex");
	const historical = ["OLD A\n", "OLD B\n"] as const;
	const candidates = historical.map((text) => ({ size: Buffer.byteLength(text), sha256: hash(text) }));

	for (const old of historical) {
		const b = tempDir("pi-persona-migration-bundled-");
		const u = userDir();
		fs.mkdirSync(path.join(b, "personas"), { recursive: true });
		fs.mkdirSync(path.join(u, "agents"), { recursive: true });
		fs.writeFileSync(path.join(b, "personas", "elite.md"), "CURRENT ELITE\n");
		fs.writeFileSync(path.join(u, "agents", "elite.md"), old);

		const result = migratePristineSeededDefaults(b, u, {
			legacyDefaults: { "personas/elite.md": candidates },
		});

		assert.deepEqual(result.migrated, [path.join(u, "agents", "elite.md")], `migrates ${old.trim()}`);
		assert.equal(read(path.join(u, "agents", "elite.md")), "CURRENT ELITE\n");
	}
});

test("a pristine seeded flow upgrades in the flows directory and a customized flow stays intact", () => {
	const user = userDir();
	const name = "gated-build.flow.json";
	for (const dir of ["agents", "flows"]) fs.mkdirSync(path.join(user, dir));
	const target = path.join(user, "flows", name);
	const other = path.join(user, "agents", name);
	const previous = "old flow";
	const spec = { size: previous.length, sha256: createHash("sha256").update(previous).digest("hex") };
	const options = { legacyDefaults: { [`flows/${name}`]: spec } };
	fs.writeFileSync(target, previous);
	fs.writeFileSync(other, previous);
	assert.deepEqual(migratePristineSeededDefaults(REPO_ROOT, user, options).migrated, [target]);
	assert.equal(read(target), read(path.join(REPO_ROOT, "flows", name)));
	assert.equal(read(other), previous);
	fs.writeFileSync(target, "our flow");
	assert.deepEqual(migratePristineSeededDefaults(REPO_ROOT, user, options).migrated, []);
	assert.equal(read(target), "our flow");
});

test("migration applies dependencies from the historical version that actually matched", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(b, "agents"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const short = "OLD\n";
	const matched = "A DIFFERENT, LONGER OLD DEFAULT\n";
	const spec = (text: string, addition: string) => ({
		size: Buffer.byteLength(text),
		sha256: createHash("sha256").update(text).digest("hex"),
		requiredAdditions: [`agents/${addition}`],
	});
	fs.writeFileSync(path.join(b, "personas", "elite.md"), "CURRENT ELITE\n");
	fs.writeFileSync(path.join(b, "agents", "short-only.md"), "SHORT\n");
	fs.writeFileSync(path.join(b, "agents", "matched-only.md"), "MATCHED\n");
	fs.writeFileSync(path.join(u, "agents", "elite.md"), matched);

	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: {
			"personas/elite.md": [spec(short, "short-only.md"), spec(matched, "matched-only.md")],
		},
	});

	assert.deepEqual(result.installed, [path.join(u, "agents", "matched-only.md")]);
	assert.equal(fs.existsSync(path.join(u, "agents", "short-only.md")), false);
	assert.equal(read(path.join(u, "agents", "elite.md")), "CURRENT ELITE\n");
});

test("migratePristineSeededDefaults rejects a symlink instead of replacing its target", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const target = path.join(u, "target.md");
	fs.writeFileSync(target, "OLD DEFAULT\n");
	const user = path.join(u, "agents", "dev.md");
	try {
		fs.symlinkSync(target, user);
	} catch {
		return; // symlinks may be disabled on a restricted Windows checkout
	}
	const hash = createHash("sha256").update("OLD DEFAULT\n").digest("hex");
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: { "personas/dev.md": { size: "OLD DEFAULT\n".length, sha256: hash } },
	});
	assert.deepEqual(result.migrated, []);
	assert.equal(read(target), "OLD DEFAULT\n");
});

test("migration inspects only explicit legacy entries and never opens an unrelated huge custom file", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const old = "OLD DEFAULT\n";
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.writeFileSync(path.join(u, "agents", "dev.md"), old);
	const custom = path.join(u, "agents", "custom.md");
	fs.writeFileSync(custom, Buffer.alloc(4 * 1024 * 1024, 0x78));
	const opened: string[] = [];
	const io: SeedMigrationIO = {
		lstat: fs.lstatSync,
		open: (file) => {
			opened.push(file);
			return fs.openSync(file, "r");
		},
		fstat: fs.fstatSync,
		read: (fd, maxBytes) => {
			const buffer = Buffer.alloc(maxBytes);
			const bytes = fs.readSync(fd, buffer, 0, maxBytes, 0);
			return buffer.subarray(0, bytes);
		},
		close: fs.closeSync,
	};
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: { "personas/dev.md": { size: Buffer.byteLength(old), sha256: createHash("sha256").update(old).digest("hex") } },
		io,
	});
	assert.deepEqual(result.migrated, [path.join(u, "agents", "dev.md")]);
	assert.ok(!opened.includes(custom), "unrelated custom bytes were never opened");
});

test("migration bounds a file that grows after fstat and skips it", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const old = "OLD DEFAULT\n";
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.writeFileSync(path.join(u, "agents", "dev.md"), old);
	const maxReads: number[] = [];
	const stat = { dev: 1, ino: 2, nlink: 1, size: Buffer.byteLength(old), isFile: () => true };
	const io: SeedMigrationIO = {
		lstat: () => stat,
		open: () => 7,
		fstat: () => stat,
		read: (_fd, maxBytes) => {
			maxReads.push(maxBytes);
			return Buffer.alloc(maxBytes); // sentinel byte proves growth
		},
		close: () => {},
	};
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: { "personas/dev.md": { size: Buffer.byteLength(old), sha256: createHash("sha256").update(old).digest("hex") } },
		io,
	});
	assert.deepEqual(result.migrated, []);
	assert.deepEqual(maxReads, [Buffer.byteLength(old) + 1]);
});

test("migration never overwrites a concurrent edit in the final replacement window", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const old = "OLD DEFAULT\n";
	const target = path.join(u, "agents", "dev.md");
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.writeFileSync(target, old);
	const spec = { size: Buffer.byteLength(old), sha256: createHash("sha256").update(old).digest("hex") };
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: { "personas/dev.md": spec },
		beforeInstall: () => fs.writeFileSync(target, "USER EDIT WON THE RACE\n"),
	});
	assert.deepEqual(result.migrated, []);
	assert.equal(read(target), "USER EDIT WON THE RACE\n");
	assert.ok(result.warnings.some((warning) => warning.includes("changed during migration")));
});

function backupLockedMigration(beforeInstall?: (target: string) => void) {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const old = "OLD DEFAULT\n";
	const target = path.join(u, "agents", "dev.md");
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.writeFileSync(target, old);
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: { "personas/dev.md": { size: Buffer.byteLength(old), sha256: createHash("sha256").update(old).digest("hex") } },
		...(beforeInstall ? { beforeInstall: () => beforeInstall(target) } : {}),
		io: {
			// A Windows EBUSY on the old backup: only the backup removal fails.
			remove: (file) => {
				if (file.endsWith(".bak")) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
				fs.rmSync(file, { force: true });
			},
		},
	});
	return { result, target };
}

test("a locked backup after a successful install still records the migration and warns about the leftover", () => {
	const { result, target } = backupLockedMigration();
	assert.equal(read(target), "CURRENT DEFAULT\n", "the new default was installed");
	assert.deepEqual(result.migrated, [target]);
	assert.ok(result.warnings.some((w) => w.includes("backup remains") && w.includes(".bak")), result.warnings.join("\n"));
	assert.ok(!result.warnings.some((w) => w.includes("replacement warning")), "the upgrade itself did not fail");
});

test("a locked backup after losing the install race keeps the user's edit, reports skipped, and warns about the leftover", () => {
	const { result, target } = backupLockedMigration((t) => fs.writeFileSync(t, "USER EDIT WON THE RACE\n"));
	assert.equal(read(target), "USER EDIT WON THE RACE\n");
	assert.deepEqual(result.migrated, []);
	assert.ok(result.skipped.includes(target));
	assert.ok(result.warnings.some((w) => w.includes("changed during migration")), result.warnings.join("\n"));
	assert.ok(result.warnings.some((w) => w.includes("backup remains") && w.includes(".bak")), result.warnings.join("\n"));
});

test("migration stages exclusively and installs with an atomic hard-link", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const old = "OLD DEFAULT\n";
	const target = path.join(u, "agents", "dev.md");
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.writeFileSync(target, old);
	const flags: number[] = [];
	let linked = false;
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: { "personas/dev.md": { size: Buffer.byteLength(old), sha256: createHash("sha256").update(old).digest("hex") } },
		io: {
			copyFile: (from, to, copyFlags) => {
				flags.push(copyFlags ?? 0);
				fs.copyFileSync(from, to, copyFlags);
			},
			link: (from, to) => {
				linked = true;
				fs.linkSync(from, to);
			},
		},
	});
	assert.deepEqual(result.migrated, [target]);
	assert.equal(linked, true, "installation uses hard-link creation, not copy-to-target");
	assert.ok(flags.some((value) => (value & fs.constants.COPYFILE_EXCL) !== 0), "staging uses exclusive creation");
	assert.equal(read(target), "CURRENT DEFAULT\n");
});

test("migration still installs exclusively on a filesystem without hard links", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const old = "OLD DEFAULT\n";
	const target = path.join(u, "agents", "dev.md");
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.writeFileSync(target, old);
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: { "personas/dev.md": { size: Buffer.byteLength(old), sha256: createHash("sha256").update(old).digest("hex") } },
		// exFAT and some network shares refuse link(2) outright.
		io: { link: () => { throw Object.assign(new Error("operation not permitted"), { code: "EPERM" }); } },
	});
	assert.deepEqual(result.migrated, [target]);
	assert.deepEqual(result.warnings, []);
	assert.equal(read(target), "CURRENT DEFAULT\n");
	assert.deepEqual(fs.readdirSync(path.join(u, "agents")), ["dev.md"], "no staging or backup file is left behind");
});

test("a preexisting random staging path is never followed, overwritten, or removed", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const old = "OLD DEFAULT\n";
	const target = path.join(u, "agents", "dev.md");
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.writeFileSync(target, old);
	const staged = `${target}.pi-persona-migrate-${process.pid}-fixed.tmp`;
	fs.writeFileSync(staged, "KEEP THIS CRASH RECOVERY FILE\n");
	const result = migratePristineSeededDefaults(b, u, {
		idFactory: () => "fixed",
		legacyDefaults: { "personas/dev.md": { size: Buffer.byteLength(old), sha256: createHash("sha256").update(old).digest("hex") } },
	});
	assert.deepEqual(result.migrated, []);
	assert.equal(read(staged), "KEEP THIS CRASH RECOVERY FILE\n");
	assert.equal(read(target), old);
	assert.ok(result.warnings.some((warning) => warning.includes("staging path already exists")));
});

test("migration exposes inspection I/O failures as diagnostics", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	fs.writeFileSync(path.join(b, "personas", "dev.md"), "CURRENT DEFAULT\n");
	fs.writeFileSync(path.join(u, "agents", "dev.md"), "OLD DEFAULT\n");
	const io: SeedMigrationIO = { open: () => { throw new Error("open failed"); } };
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: { "personas/dev.md": { size: 12, sha256: "unused" } },
		io,
	});
	assert.equal(result.migrated.length, 0);
	assert.ok(result.warnings.some((warning) => warning.includes("open failed")));
});

test("an eligible parent installs its missing required addition before migrating", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(b, "agents"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const old = "OLD ELITE\n";
	fs.writeFileSync(path.join(b, "personas", "elite.md"), "CURRENT ELITE\n");
	fs.writeFileSync(path.join(b, "agents", "evidence-verifier.md"), "EVIDENCE VERIFIER\n");
	fs.writeFileSync(path.join(u, "agents", "elite.md"), old);
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: {
			"personas/elite.md": {
				size: Buffer.byteLength(old),
				sha256: createHash("sha256").update(old).digest("hex"),
				requiredAdditions: ["agents/evidence-verifier.md"],
			},
		},
	});
	assert.deepEqual(result.installed, [path.join(u, "agents", "evidence-verifier.md")]);
	assert.deepEqual(result.migrated, [path.join(u, "agents", "elite.md")]);
	assert.equal(read(path.join(u, "agents", "evidence-verifier.md")), "EVIDENCE VERIFIER\n");
	assert.equal(read(path.join(u, "agents", "elite.md")), "CURRENT ELITE\n");
});

test("fresh or edited parents do not install required additions", () => {
	for (const mode of ["fresh", "edited"] as const) {
		const b = tempDir("pi-persona-migration-bundled-");
		const u = userDir();
		fs.mkdirSync(path.join(b, "personas"), { recursive: true });
		fs.mkdirSync(path.join(b, "agents"), { recursive: true });
		fs.mkdirSync(path.join(u, "agents"), { recursive: true });
		const old = "OLD ELITE\n";
		fs.writeFileSync(path.join(b, "personas", "elite.md"), "CURRENT ELITE\n");
		fs.writeFileSync(path.join(b, "agents", "evidence-verifier.md"), "EVIDENCE VERIFIER\n");
		if (mode === "edited") fs.writeFileSync(path.join(u, "agents", "elite.md"), "USER EDIT\n");
		const result = migratePristineSeededDefaults(b, u, {
			legacyDefaults: {
				"personas/elite.md": {
					size: Buffer.byteLength(old),
					sha256: createHash("sha256").update(old).digest("hex"),
					requiredAdditions: ["agents/evidence-verifier.md"],
				},
			},
		});
		assert.deepEqual(result.installed, [], `${mode}: no dependency install`);
		assert.deepEqual(result.migrated, [], `${mode}: no parent migration`);
		assert.equal(fs.existsSync(path.join(u, "agents", "evidence-verifier.md")), false, `${mode}: dependency remains absent`);
	}
});

test("a required-addition failure leaves the eligible parent on its old bytes", () => {
	const b = tempDir("pi-persona-migration-bundled-");
	const u = userDir();
	fs.mkdirSync(path.join(b, "personas"), { recursive: true });
	fs.mkdirSync(path.join(b, "agents"), { recursive: true });
	fs.mkdirSync(path.join(u, "agents"), { recursive: true });
	const old = "OLD ELITE\n";
	const parent = path.join(u, "agents", "elite.md");
	fs.writeFileSync(path.join(b, "personas", "elite.md"), "CURRENT ELITE\n");
	fs.writeFileSync(path.join(b, "agents", "evidence-verifier.md"), "EVIDENCE VERIFIER\n");
	fs.writeFileSync(parent, old);
	const result = migratePristineSeededDefaults(b, u, {
		legacyDefaults: {
			"personas/elite.md": {
				size: Buffer.byteLength(old),
				sha256: createHash("sha256").update(old).digest("hex"),
				requiredAdditions: ["agents/evidence-verifier.md"],
			},
		},
		io: {
			copyFile: (from, to, flags) => {
				if (from.endsWith(path.join("agents", "evidence-verifier.md"))) throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
				fs.copyFileSync(from, to, flags);
			},
		},
	});
	assert.deepEqual(result.installed, []);
	assert.deepEqual(result.migrated, []);
	assert.equal(read(parent), old, "dependency failure never mutates the parent");
	assert.ok(result.warnings.some((warning) => warning.includes("required addition")));
});

test("no legacy digest matches a CURRENTLY shipped file — an entry that did would migrate nothing", () => {
	// The table records the bytes of PREVIOUS releases, hashed in the repository's canonical LF form
	// (.gitattributes pins `eol=lf`, which is what ships). Hashing the working copy instead — CRLF on
	// Windows, or simply the current file — produces an entry that can never match a user's stale copy
	// and silently ships the change inert. This catches both mistakes at once.
	const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
	for (const [asset, entry] of Object.entries(LEGACY_SEEDED_DEFAULTS)) {
		const file = path.join(repoRoot, asset);
		if (!fs.existsSync(file)) continue;
		const shipped = fs.readFileSync(file).toString("utf8").split(String.fromCharCode(13) + String.fromCharCode(10)).join(String.fromCharCode(10));
		const digest = createHash("sha256").update(shipped, "utf8").digest("hex");
		for (const spec of Array.isArray(entry) ? entry : [entry]) {
			assert.notEqual(spec.sha256, digest, `${asset}: a legacy digest equals the file being shipped, so nothing would ever be migrated`);
		}
	}
});

test("v1.17.6 pristine Dev, Elite, MAGI, and Swarm copies have LF and CRLF migration fingerprints", () => {
	const previous = [
		["personas/dev.md", 3013, "fb5dc172b1831e4511746bc454cf455ecd65de6651d269d0508e050ba33195b9", 3063, "63e31bee43dded900afaa48f9e1d824b22689c31c126f6dd1f3c5ce12b86c096"],
		["personas/elite.md", 17767, "187d854e1a920a04c86964c15b7832e3c17e75e04c053f0efee11011e749b262", 18025, "38d0c7d610f8163521237ed0a0b037b8c74716d58360f5c77f09440e4ef0cb2f"],
		["personas/magi.md", 2462, "c6e33eb98cd73f31e0d24784782466a8752efde4ec510c9b8f643b12b6f0be0e", 2499, "78d205a3291bfb26cfad8a1eec9bed7e19b3445aa81d6e9644427f1ae30ccd04"],
		["personas/swarm.md", 3003, "0e99ce86374b81abdf4577bb5fe661f0cd336a7b12239e914656906c850d93d7", 3051, "da9e3f8ed7a667d1d19573bf936b6893016553b4eaf6826874f49b2cee4b9320"],
	] as const;
	for (const [asset, lfSize, lfHash, crlfSize, crlfHash] of previous) {
		const entry = LEGACY_SEEDED_DEFAULTS[asset];
		assert.ok(entry, `${asset} has no legacy migration row`);
		const specs = Array.isArray(entry) ? entry : [entry];
		assert.ok(specs.some((spec) => spec.size === lfSize && spec.sha256 === lfHash), `${asset} is missing the v1.17.6 LF blob fingerprint`);
		assert.ok(specs.some((spec) => spec.size === crlfSize && spec.sha256 === crlfHash), `${asset} is missing the v1.17.6 CRLF fingerprint`);
	}
});

test("the MAGI cores carry a legacy digest, so an existing install gains their verticalization", () => {
	// Agents are seeded COPIES, not a live layer read from the package: without an entry here the
	// `purpose:` added to the three cores reaches only brand-new installs.
	for (const core of ["agents/melchior.md", "agents/balthasar.md", "agents/casper.md"]) {
		assert.ok(LEGACY_SEEDED_DEFAULTS[core], `${core} has no legacy digest — its update would ship inert`);
	}
});

test("swarm carries a legacy digest, so an existing install gains the live-peer section", () => {
	assert.ok(LEGACY_SEEDED_DEFAULTS["personas/swarm.md"], "personas/swarm.md has no legacy digest — its 1.12.2 live-peer section would ship inert");
});

test("v1.14.1 pristine Elite and evidence-verifier copies migrate for both checkout EOL forms", () => {
	const assets = [
		["personas/elite.md", "elite.md"],
		["agents/evidence-verifier.md", "evidence-verifier.md"],
	] as const;
	const bundledDir = tempDir("pi-persona-v1141-bundled-");
	fs.mkdirSync(path.join(bundledDir, "personas"), { recursive: true });
	fs.mkdirSync(path.join(bundledDir, "agents"), { recursive: true });
	for (const [asset] of assets) {
		const destination = path.join(bundledDir, asset);
		fs.copyFileSync(path.join(REPO_ROOT, asset), destination);
	}

	for (const lineEnding of ["\n", "\r\n"] as const) {
		const userDirForForm = userDir();
		fs.mkdirSync(path.join(userDirForForm, "agents"), { recursive: true });
		for (const [asset, name] of assets) {
			fs.writeFileSync(path.join(userDirForForm, "agents", name), withLineEnding(v1141Blob(asset), lineEnding));
		}

		const result = migratePristineSeededDefaults(bundledDir, userDirForForm);
		assert.deepEqual(result.migrated.sort(), assets.map(([, name]) => path.join(userDirForForm, "agents", name)).sort(), `migrates ${lineEnding === "\n" ? "LF" : "CRLF"} copies`);
		assert.deepEqual(result.installed, [], "the already-seeded dependency is not reinstalled");
		for (const [, name] of assets) {
			assert.deepEqual(fs.readFileSync(path.join(userDirForForm, "agents", name)), fs.readFileSync(path.join(bundledDir, name === "elite.md" ? "personas/elite.md" : "agents/evidence-verifier.md")));
		}
	}
});

test("v1.14.1 custom Elite and evidence-verifier copies remain untouched", () => {
	const assets = [
		["personas/elite.md", "elite.md"],
		["agents/evidence-verifier.md", "evidence-verifier.md"],
	] as const;
	const bundledDir = tempDir("pi-persona-v1141-custom-bundled-");
	const userDirForCustom = userDir();
	fs.mkdirSync(path.join(bundledDir, "personas"), { recursive: true });
	fs.mkdirSync(path.join(bundledDir, "agents"), { recursive: true });
	fs.mkdirSync(path.join(userDirForCustom, "agents"), { recursive: true });
	for (const [asset, name] of assets) {
		fs.copyFileSync(path.join(REPO_ROOT, asset), path.join(bundledDir, asset));
		const custom = Buffer.concat([v1141Blob(asset), Buffer.from("\n\n# local customization\n")]);
		fs.writeFileSync(path.join(userDirForCustom, "agents", name), custom);
	}

	const result = migratePristineSeededDefaults(bundledDir, userDirForCustom);
	assert.deepEqual(result.migrated, []);
	assert.deepEqual(result.installed, []);
	for (const [, name] of assets) {
		assert.match(fs.readFileSync(path.join(userDirForCustom, "agents", name), "utf8"), /# local customization/);
	}
});

test("v1.17.1 pristine Audit and Elite copies migrate for both checkout EOL forms", () => {
	// The legacy table is what carries a prompt change to existing installs: a wrong digest ships it inert.
	const fixture = (name: string) => fs.readFileSync(fileURLToPath(new URL(`../../fixtures/personas-1.17.1/${name}`, import.meta.url)));
	const bundledDir = tempDir("pi-persona-v1171-bundled-");
	fs.mkdirSync(path.join(bundledDir, "personas"), { recursive: true });
	fs.mkdirSync(path.join(bundledDir, "agents"), { recursive: true });
	for (const asset of ["personas/audit.md", "personas/elite.md", "agents/evidence-verifier.md"]) {
		fs.copyFileSync(path.join(REPO_ROOT, asset), path.join(bundledDir, asset));
	}
	for (const lineEnding of ["\n", "\r\n"] as const) {
		const userDirForForm = userDir();
		fs.mkdirSync(path.join(userDirForForm, "agents"), { recursive: true });
		fs.copyFileSync(path.join(REPO_ROOT, "agents/evidence-verifier.md"), path.join(userDirForForm, "agents", "evidence-verifier.md"));
		for (const name of ["audit.md", "elite.md"]) {
			fs.writeFileSync(path.join(userDirForForm, "agents", name), withLineEnding(fixture(name), lineEnding));
		}
		const result = migratePristineSeededDefaults(bundledDir, userDirForForm);
		const label = lineEnding === "\n" ? "LF" : "CRLF";
		assert.deepEqual(result.migrated.sort(), ["audit.md", "elite.md"].map((name) => path.join(userDirForForm, "agents", name)).sort(), `migrates ${label} copies`);
		for (const name of ["audit.md", "elite.md"]) {
			assert.deepEqual(fs.readFileSync(path.join(userDirForForm, "agents", name)), fs.readFileSync(path.join(bundledDir, "personas", name)), `${name} now matches the shipped persona (${label})`);
		}
	}
});

test("a v1.14.0 pristine Elite (19,312 B) migrates and installs its required evidence-verifier", () => {
	const bundledDir = tempDir("pi-persona-v1140-bundled-");
	fs.mkdirSync(path.join(bundledDir, "personas"), { recursive: true });
	fs.mkdirSync(path.join(bundledDir, "agents"), { recursive: true });
	for (const asset of ["personas/elite.md", "agents/evidence-verifier.md"]) fs.copyFileSync(path.join(REPO_ROOT, asset), path.join(bundledDir, asset));
	const userDirForOld = userDir();
	fs.mkdirSync(path.join(userDirForOld, "agents"), { recursive: true });
	const elite = path.join(userDirForOld, "agents", "elite.md");
	fs.copyFileSync(fileURLToPath(new URL("../../fixtures/personas-1.14.0/elite.md", import.meta.url)), elite);

	const result = migratePristineSeededDefaults(bundledDir, userDirForOld);
	assert.deepEqual(result.migrated, [elite]);
	assert.deepEqual(result.installed, [path.join(userDirForOld, "agents", "evidence-verifier.md")]);
	assert.deepEqual(fs.readFileSync(elite), fs.readFileSync(path.join(bundledDir, "personas/elite.md")));
});

/** A bundled layout holding only the shipped planner and the architect agent its `design` loop seats. */
function plannerBundle(): string {
	const bundledDir = tempDir("pi-persona-planner-bundled-");
	fs.mkdirSync(path.join(bundledDir, "personas"), { recursive: true });
	fs.mkdirSync(path.join(bundledDir, "agents"), { recursive: true });
	for (const asset of ["personas/planner.md", "agents/architect.md"]) fs.copyFileSync(path.join(REPO_ROOT, asset), path.join(bundledDir, asset));
	return bundledDir;
}

const V1171_PLANNER = fileURLToPath(new URL("../../fixtures/personas-1.17.1/planner.md", import.meta.url));

test("a pristine v1.17.1 planner migrates for both checkout EOL forms and installs its required architect", () => {
	// The new planner's default council seats `architect`; bundled agents are only a seed source, so a migration that
	// swapped the persona without the agent would leave an existing install with a planner whose default council fails.
	const bundledDir = plannerBundle();
	for (const lineEnding of ["\n", "\r\n"] as const) {
		const label = lineEnding === "\n" ? "LF" : "CRLF";
		const userDirForForm = userDir();
		fs.mkdirSync(path.join(userDirForForm, "agents"), { recursive: true });
		const planner = path.join(userDirForForm, "agents", "planner.md");
		const architect = path.join(userDirForForm, "agents", "architect.md");
		fs.writeFileSync(planner, withLineEnding(fs.readFileSync(V1171_PLANNER), lineEnding));

		const result = migratePristineSeededDefaults(bundledDir, userDirForForm);
		assert.deepEqual(result.warnings, [], label);
		assert.deepEqual(result.migrated, [planner], `${label}: the planner migrates`);
		assert.deepEqual(result.installed, [architect], `${label}: the architect it needs is installed with it`);
		assert.deepEqual(fs.readFileSync(planner), fs.readFileSync(path.join(bundledDir, "personas", "planner.md")), `${label}: the planner now matches the shipped persona`);
		assert.deepEqual(fs.readFileSync(architect), fs.readFileSync(path.join(bundledDir, "agents", "architect.md")), `${label}: the architect matches the shipped agent`);
	}
});

test("a user-modified planner is left alone and installs no architect", () => {
	const bundledDir = plannerBundle();
	const userDirForCustom = userDir();
	fs.mkdirSync(path.join(userDirForCustom, "agents"), { recursive: true });
	const planner = path.join(userDirForCustom, "agents", "planner.md");
	const customized = Buffer.concat([fs.readFileSync(V1171_PLANNER), Buffer.from("\n# local customization\n")]);
	fs.writeFileSync(planner, customized);

	const result = migratePristineSeededDefaults(bundledDir, userDirForCustom);
	assert.deepEqual(result.migrated, []);
	assert.deepEqual(result.installed, []);
	assert.deepEqual(fs.readFileSync(planner), customized);
	assert.equal(fs.existsSync(path.join(userDirForCustom, "agents", "architect.md")), false, "a planner the user owns pulls in nothing");
});

test("verifier distinguishes documented platform skips from unexpected skips and migrates only pristine v1.17.6 copies", () => {
	const verifier = fs.readFileSync(path.join(REPO_ROOT, "agents/verifier.md"), "utf8");
	assert.match(verifier, /explicit project-documented platform.*skips.*untested/i);
	assert.match(verifier, /never.*skipped.*passed/i);
	assert.match(verifier, /unexpected.*new.*skip|new.*unexpected.*skip/i);
	assert.match(verifier, /weakened checks/i);

	const previous = (() => {
		try {
			return execFileSync("git", ["show", "v1.17.6:agents/verifier.md"], { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "ignore"] });
		} catch {
			return undefined;
		}
	})();
	const entry = LEGACY_SEEDED_DEFAULTS["agents/verifier.md"];
	assert.ok(entry, "the changed verifier agent has a seed migration entry");
	const specs = Array.isArray(entry) ? entry : [entry];
	const oldLF = Buffer.from((previous?.toString("utf8") ?? "").replaceAll("\r\n", "\n"), "utf8");
	const oldCRLF = withLineEnding(oldLF, "\r\n");
	const digest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
	assert.ok(specs.some((spec) => spec.size === 1979 && spec.sha256 === "eeb8f50e21bd1f8ca3d821d45a9b99b37f21c2987bce7c93d647666054245c2e"), "the v1.17.6 LF digest is recorded");
	assert.ok(specs.some((spec) => spec.size === 1998 && spec.sha256 === "66aa4b460b1183a0448fa7b210fc2308da37ce62f8e588dbbbda0bf53c0d2bb7"), "the v1.17.6 CRLF digest is recorded");
	if (!previous) return; // Shallow/installed trees still verify the pinned migration identities above.
	assert.equal(digest(oldLF), "eeb8f50e21bd1f8ca3d821d45a9b99b37f21c2987bce7c93d647666054245c2e");
	assert.equal(digest(oldCRLF), "66aa4b460b1183a0448fa7b210fc2308da37ce62f8e588dbbbda0bf53c0d2bb7");

	const bundledDir = tempDir("pi-persona-v1176-verifier-bundled-");
	fs.mkdirSync(path.join(bundledDir, "agents"), { recursive: true });
	fs.copyFileSync(path.join(REPO_ROOT, "agents/verifier.md"), path.join(bundledDir, "agents/verifier.md"));
	for (const lineEnding of ["\n", "\r\n"] as const) {
		const label = lineEnding === "\n" ? "LF" : "CRLF";
		const userDirForForm = userDir();
		fs.mkdirSync(path.join(userDirForForm, "agents"), { recursive: true });
		const target = path.join(userDirForForm, "agents", "verifier.md");
		fs.writeFileSync(target, withLineEnding(previous, lineEnding));
		const result = migratePristineSeededDefaults(bundledDir, userDirForForm, { legacyDefaults: { "agents/verifier.md": entry } });
		assert.deepEqual(result.migrated, [target], `${label}: pristine v1.17.6 bytes migrate`);
		assert.deepEqual(fs.readFileSync(target), fs.readFileSync(path.join(bundledDir, "agents/verifier.md")), `${label}: migrated bytes match the current shipped verifier`);

		const customDir = userDir();
		fs.mkdirSync(path.join(customDir, "agents"), { recursive: true });
		const customTarget = path.join(customDir, "agents", "verifier.md");
		const custom = Buffer.concat([withLineEnding(previous, lineEnding), Buffer.from(`${lineEnding}# Local customization${lineEnding}`)]);
		fs.writeFileSync(customTarget, custom);
		const preserved = migratePristineSeededDefaults(bundledDir, customDir, { legacyDefaults: { "agents/verifier.md": entry } });
		assert.deepEqual(preserved.migrated, [], `${label}: customized copy is not migrated`);
		assert.deepEqual(fs.readFileSync(customTarget), custom, `${label}: user-installed agent edits survive`);
	}
});

test("every shipped asset that changed since the last release tag carries that tag's digest in the legacy table", () => {
	// Hand upkeep of LEGACY_SEEDED_DEFAULTS already failed once (1.11-1.14 shipped without rows), so a
	// forgotten row is a red test, not a review comment. Release prep adds the previous tag's row; this
	// prints it, for BOTH checkout line-ending forms (a Windows checkout copies CRLF bytes) and with the
	// size the migration also compares. Last tag only — older gaps are history, not this release's job.
	// Skips without git/tags (an npm-installed copy, or CI's depth-1 checkout).
	const git = (...args: string[]): Buffer | undefined => {
		try {
			return execFileSync("git", args, { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 });
		} catch {
			return undefined;
		}
	};
	const tag = git("describe", "--tags", "--abbrev=0", "--match", "v*")?.toString("utf8").trim();
	if (!tag) return;
	const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
	const missing: string[] = [];
	for (const dir of ["personas", "agents"]) {
		for (const name of fs.readdirSync(path.join(REPO_ROOT, dir)).filter((f) => f.endsWith(".md"))) {
			const asset = `${dir}/${name}`;
			const old = git("show", `${tag}:${asset}`);
			if (!old) continue; // new since the tag: nothing older to migrate
			const current = Buffer.from(fs.readFileSync(path.join(REPO_ROOT, asset), "utf8").replaceAll("\r\n", "\n"), "utf8");
			if (sha256(old) === sha256(current)) continue;
			const entry = LEGACY_SEEDED_DEFAULTS[asset];
			const specs = Array.isArray(entry) ? entry : entry ? [entry] : [];
			for (const lineEnding of ["\n", "\r\n"] as const) {
				const bytes = withLineEnding(old, lineEnding);
				if (!specs.some((spec) => spec.sha256 === sha256(bytes) && spec.size === bytes.byteLength)) {
					missing.push(`${asset}: add { size: ${bytes.byteLength}, sha256: "${sha256(bytes)}" }, // ${tag} ${lineEnding === "\n" ? "LF" : "CRLF"}`);
				}
			}
		}
	}
	assert.deepEqual(missing, [], `LEGACY_SEEDED_DEFAULTS lacks the ${tag} bytes of changed assets, so their prompt update would ship inert:\n${missing.join("\n")}`);
});
