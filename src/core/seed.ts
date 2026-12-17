/**
 * Seeding the bundled defaults into the user's Pi agent dir, so a user can edit/extend them
 * and the supervisor always runs the user's copies (they shadow the builtin by discovery
 * precedence). `force` overwrites existing files — that is the "restore originals" command;
 * non-force keeps user edits (first run / pulling in new defaults).
 *
 * Layout mirrors discovery: personas + agents live together under `<user>/agents` (classified
 * by `persona: true`), teams in `<user>/teams.yaml`, and contracts/presets in
 * their own `<user>/<kind>` dirs. Persona and agent names are one shared namespace at runtime; a
 * colliding seed is reported and the persona wins the single shared user file. The loader then
 * reports the ambiguity instead of silently splitting the namespaces.
 *
 * Pure over node:fs (no Pi imports), so the copy/skip logic is unit-tested with temp dirs.
 */

import { createHash, randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	copyFileSync,
	existsSync,
	fstatSync,
	linkSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	readdirSync,
	renameSync,
	rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** The small portion of `fs.Stats` needed to reject links and revalidate an opened file. */
export interface SeedFileStat {
	dev: number;
	ino: number;
	nlink: number;
	size: number;
	isFile(): boolean;
}

/** Per-activation filesystem seam. Production leaves it empty; tests can prove rejected files are
 *  never opened/read and that the content read is bounded without replacing process-wide `node:fs`. */
export interface SeedFileIO {
	lstat?: (path: string) => SeedFileStat;
	open?: (path: string) => number;
	fstat?: (fd: number) => SeedFileStat;
	/** Read at most `maxBytes` from offset zero. */
	read?: (fd: number, maxBytes: number) => Buffer;
	close?: (fd: number) => void;
}

export interface SeedResult {
	/** Absolute paths written. */
	copied: string[];
	/** Absolute paths left untouched (already existed, or a persona owned a colliding name). */
	skipped: string[];
	/** Basenames present in both bundled persona and agent sources; the persona wins seeding. */
	collisions?: string[];
	/** Per-file failures (a destination locked by an editor/AV on Windows, EACCES…). One bad
	 *  file must not abort the whole seed: the rest still lands and each failure is named. */
	warnings?: string[];
}

/** Exact bytes from earlier releases whose seeded copies are known to be stale. A user file is
 * eligible only when BOTH size and digest match. Keep this explicit allow-list deliberately
 * small: it is a migration policy, not a fuzzy upgrader. Before tagging a release, add the
 * previous tag's digest for every changed asset; the guard test in seed.test.ts prints the row. */
export interface SeededDefaultSpec {
	size: number;
	sha256: string;
	/** Bundled agent files that must exist before this parent default may be migrated. */
	requiredAdditions?: readonly string[];
}

/** One seeded asset can have several known-pristine historical byte sequences. */
export type SeededDefaultEntry = SeededDefaultSpec | readonly SeededDefaultSpec[];

const ELITE_REQUIRED_ADDITIONS = ["agents/evidence-verifier.md"] as const;
/** A migrated planner declares the `design` loop, whose generator is the `architect` agent. */
const PLANNER_REQUIRED_ADDITIONS = ["agents/architect.md"] as const;

export const LEGACY_SEEDED_DEFAULTS: Readonly<Record<string, SeededDefaultEntry>> = {
	"personas/minimal.md": [
		// 286acf54 pristine seed (LF and CRLF).
		{ size: 1246, sha256: "5575c39b40bab81e092d510e9a2ad1329ad4f91d325ab56af855cd3f4d34ebfc" },
		{ size: 1272, sha256: "9009edd687070b22397fd726017c358dab3e4e738e678024611e04d62ed9d258" },
	],
	"personas/multiagent.md": [
		// v2.0.0 pristine seed (LF and CRLF).
		{ size: 1176, sha256: "e617c06531efd65d62a092277bf19e01e7d86c25adf899adaf3696141a20bb15" },
		{ size: 1199, sha256: "8b168d623c83ad30de5c115f4e4296d9fecf4133c262e2aef5c892d4e2497199" },
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 1114, sha256: "26ab517d4b1742a124b56840db3a2b56c048cb02e6f103b18f7fa4d103904be4" },
		{ size: 1137, sha256: "290412895a60eff1cd6f78cd88458bfe5409912c15234c73eab8ac00559c93d2" },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 1015, sha256: "af4f4c6659cf94fe449122cb0bda9513258bcd046db0f9e07ede5924528d4734" },
		{ size: 1037, sha256: "5f44844b2d6c20401d096d7e9c82914452c2ef346f638dcbb1ca39fd5bcd1c40" },
		// Pristine experience refresh before tool preferences (LF and CRLF).
		{ size: 978, sha256: "ed46c2c7497c410f2cd2e1bba552da976dc20661e597eb940429e11129bde7a6" },
		{ size: 999, sha256: "ccece5a5c28938e614c797a3eea4690000a7d8643fa1095037a8b96e8f489fc2" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 2851, sha256: "123d49e644ffa655f4dc49c8bfa458437e3be64ecae4a4a6ffa430a53864c035" },
		{ size: 2873, sha256: "aa0fc581228cad6d6402d5fb240d93f8393bd594017371681a851fbfe3df17a7" },
	],
	"personas/dev.md": [
		// v2.0.0 pristine seed (LF and CRLF).
		{ size: 1814, sha256: "11778e75d27f2964d358a106af7fcfc694dc27dae8bdde80781fd7cbc7245ab4" },
		{ size: 1850, sha256: "9ec1cd96d815474baee01e0dfed40eb8cf28e365e9ccd507776239315bdc9e76" },
		// v1.21.2 pristine seed (LF and CRLF).
		{ size: 1666, sha256: "99fed847b75fefaccc5f65254a35b07ad073ac65e4f5edeb9d8abad0e7c84944" },
		{ size: 1698, sha256: "e5b06f42fe9cc68f744bf6868007a99f84f54fabd44fbf49a07fb27ed46f1b26" },
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 1835, sha256: "de13c2971c1d90b098c29ac2fa270f1711a32675ce0b863303c4bd02617a9da1" },
		{ size: 1867, sha256: "7c45a740141a013c7bd60fa5d183c8e31b2173010a5ca2fd74db420a01045bc6" },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 1807, sha256: "70b71948f4372aade638af42fc4d8d465293061c883cef966ec29f1417a3637b" },
		{ size: 1843, sha256: "8eed31f25a6c7bb9f9cab7f72b769d9b1856a7d85fb1be373bb7c27216762693" },
		// Pristine experience refresh before tool preferences (LF and CRLF).
		{ size: 1682, sha256: "4a6351a783cea55d828a7ddc484729fe95e846019375e9792b63ed56aaaf75f7" },
		{ size: 1714, sha256: "8c77a75987a265affaeb7583c050810863b33a63e903369252cdfde0a7491bf5" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 3010, sha256: "a67e5adea2b093fa44eddf2ab00624e2bf2d8411e86d9e5d5dca8f99e19cd00b" },
		{ size: 3059, sha256: "bdd3d52d2a2cf48ec7c4d3802729094812c4c9eab7e715a8dc96b29f3e6469dc" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 3013, sha256: "fb5dc172b1831e4511746bc454cf455ecd65de6651d269d0508e050ba33195b9" },
		{ size: 3063, sha256: "63e31bee43dded900afaa48f9e1d824b22689c31c126f6dd1f3c5ce12b86c096" },
		// v1.17.2 pristine seed (LF and CRLF checkout variants).
		{ size: 2712, sha256: "2dff44e3c6626d5eb35c5a9d74d77e345c95319bb6d310101ba53f6f330165b4" },
		{ size: 2757, sha256: "afdafb105c14a4e4ed960969779f4059491d85bf463739cf01079fe9831ace5b" },
		// v1.13.4 pristine seed (LF and CRLF checkout variants)
		{ size: 5907, sha256: "1d7abbc482a26c452e2588e405bdcb60af536df1f81aa0b709dcff70554915d2" },
		{ size: 5977, sha256: "a1b46938316636bc90f525d031490eef3ee46363abe3aa199b267449b8bff06a" },
		// Current pre-Exocom-scope prompt (LF and CRLF checkout variants).
		{ size: 3170, sha256: "caf493d2df543303c5c49731747be033ce7169749f2e5d2939aa0ae6432ff0b5" },
		{ size: 3221, sha256: "40f6f682d0adbeee8e2221b7ab3525666b64816bf40af981fbdc88d6aef46671" },
		{ size: 3985, sha256: "fb02263d97c53d6c10b6089c9c65ae7fad27a77c28434b5c892dbb87dd285e5b" },
		// v1.10.5–v1.12.0
		{ size: 5194, sha256: "0899ee3b10971c2b324e9e9c868fcab833ea80a80b83d94a1f0a95147475e9b5" },
		// v1.12.1
		{ size: 5195, sha256: "54da40a44a777f8a3b36b6c038248116e19be5a6515707747d070dc3f32ead56" },
		// v1.14.0–v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 3292, sha256: "d058a5cf683fa178ffb6c6fc98172328680d0fb19e21cf46a24d42613b5c48de" },
		{ size: 3344, sha256: "a11cd85fd22b1c426c5fe148ceab8550f1815aace0702566fea3ad742bc25c13" },
	],
	"personas/data.md": [
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 1512, sha256: "b131abec3922c658d8518d02eaf0d07adc4e325887bfc5e49c82506b9220ca42" },
		{ size: 1543, sha256: "bffe3af5e0b5757a66c2c2ddfbb13f5eda197d496f92e4880edb69f9aa7ab50f" },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 1447, sha256: "3075d9688d6466af06ab4b243105689f679342f326aaef095c17434d8b86461f" },
		{ size: 1478, sha256: "66cbde49a5c74809e71239420f45d8d78447a50dadc47590e28dbba5e68a7153" },
		// Pristine experience refresh before tool preferences (LF and CRLF).
		{ size: 1404, sha256: "4df4913be0b5e78b7f110cb1ef4b087d5962fb0dced6872a3c4a56f342b6438c" },
		{ size: 1434, sha256: "faa4eb34e7fffaa390e59b7bfdade78f1ef1efad6d3481d1605ee6ccb63ec457" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 3022, sha256: "0d33f3fbf1098ace44dbd4a607de9e29908682d9cf1e2a5499f8ba9f1f41b866" },
		{ size: 3069, sha256: "4f531c4393205697a5c6a856e04dac4d147e4a60d48fc343a732b196870fc7ff" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 2976, sha256: "d88a8ccb1b9867dc918ad3fb372847dfd71e47136dc5cdd30907c2cd8b2bfd1f" },
		{ size: 3023, sha256: "a4ae943475720691c7207c3b6448f1a069d1102658ec35732c9025c80d9be0be" },
	],
	"personas/planner.md": [
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 1249, sha256: "cea27e2bbb7663c652398ae3022b9e436ec5c1df67832f8ca6e777d34853cb3a", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		{ size: 1276, sha256: "250fe852c364678ff1267454d09576653cb332575c2e7039ce90772fda065f3e", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 1168, sha256: "429771a58cc5f98e212c5919c78a5da8d54155f4e8043d9945873743f458fadf", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		{ size: 1194, sha256: "ed22a5c49e729ce68b6a2e10b444777230febd347a246c7fc388d28b6ab7bfd1", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		// Pristine experience refresh before tool preferences (LF and CRLF).
		{ size: 1131, sha256: "995f06e9b7997499aff5979b0905cfc448b98866035e1fe71b379b00e416098e", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		{ size: 1156, sha256: "0b64a58c215b196f874889d7fe414773d466f7e0c8204f941df41d6b42023ed0", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 2784, sha256: "7905cf454c6ecb6aaf6709065a29201181841a24b73081c02c8a35b4c3c1bf57", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		{ size: 2825, sha256: "288175a0b36836408c87fdaa3608ad117a9a5f0e0ac6e4ac0a9d983c5eebd867", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 2820, sha256: "93e000f0dd79ed7019ccc0f48fa4138751469827b7d65040eb8b5ff1cd5b8056", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		{ size: 2863, sha256: "550608142f2b26a44a66d76d51e69e187b1e51ae3912888b718dae417438d25e", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		// v1.13.4 pristine seed (LF and CRLF checkout variants)
		{ size: 3350, sha256: "78a1f1c88d4d779dca46414029a247e8c48db85b3b7266be9366c6dc23714d87", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		{ size: 3397, sha256: "8055b7440f2cf1e79378196eda675bdeb5d58b8941d450f8901672cf82a9e876", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		// v1.14.0–v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 2456, sha256: "a238aa8dbe01f42edc707585d1eccee3b63401eb1dbe91b607347a49624d27cb", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
		{ size: 2493, sha256: "f8f8a8cdb6110022984556a7102f523411053282f818249c20ec8e0153c810e1", requiredAdditions: PLANNER_REQUIRED_ADDITIONS },
	],
	"personas/researcher.md": [
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 1142, sha256: "f36eb1115285d6be042e2541130dadbd93a4edf43f61944ff0cf8e5d8111015d" },
		{ size: 1164, sha256: "a1d5fcf940faacebb42aff901315f0df01229a20e11662db1269183ef2c7187e" },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 1108, sha256: "ff06884f901d21ead69b5db6d405f1be854e5d36cdedd46e97e31bf5c006cccc" },
		{ size: 1130, sha256: "7924f906c7b91324a75c8a8ecbadcd39d126d4548db5c798aef9d7976b67341e" },
		// Pristine experience refresh before tool preferences (LF and CRLF).
		{ size: 1079, sha256: "695253d71cc8f986456cd2b28b0d1b61dc8382612d0ba257b352ce4d18e298c2" },
		{ size: 1100, sha256: "4a2d3884f3521d0bfd90c5ed573326dd371bbf5aa24e8ddb23cd26790f515367" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 2616, sha256: "8c30ae4e368205287f3a7fc26fb161be6aca407731d862d5ddf558113b09d354" },
		{ size: 2652, sha256: "3b850bfd50d826a7dd9d8101b963a1fb49355d77df44b021845354fdc2850853" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 2497, sha256: "718e858bee53fd28291a3d16ce402612efb8ed61cc550b519cecf0a511ecd31f" },
		{ size: 2532, sha256: "181f9f0a24a6b9230d5a997119aac3d8839ff31f07ca2caa4567768c34052f48" },
		// v1.13.4 pristine seed (LF and CRLF checkout variants)
		{ size: 4441, sha256: "a3819ea76afee2a2f14d50c99198a09d4a4bd858e22ea9e4ceb3d868dcbb78c8" },
		{ size: 4498, sha256: "2bd9dcaf47bd4ef3d139be361d260fbf7c9caa523144548593cdfc7ea4a2246c" },
		// v1.14.0–v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 2606, sha256: "68a1e62ddde7b0b0ecfd165e699c76cf6d6f3d533b6d1051dc4d5a64e9968807" },
		{ size: 2643, sha256: "717fcd632de176e339928158516f35a6a4d82588e6ca36083726d1dbcfdc0e18" },
	],
	"personas/audit.md": [
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 1217, sha256: "2e824b076c6a865b44673d9afa62e62eb3520adb259235604ba92a63de8f560d" },
		{ size: 1242, sha256: "1e870536dd47698b1fa1fa154aeb02114e7df9cc406bbb11a29f2990d06a6fde" },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 1204, sha256: "9c7c16727afcab7660d0b870f0c2699fcd29507161672748558c6ab232f27d98" },
		{ size: 1229, sha256: "dfde92c7cc6686966096d71fa51693fe58e8aceea6c443c0067c65de12f4919c" },
		// Pristine experience refresh before tool preferences (LF and CRLF).
		{ size: 1167, sha256: "a3d47de86668c87c6e231d5a530150a19ca6eb89becef6a222bb5b451a783dcc" },
		{ size: 1191, sha256: "a5990df7624f2d721f23775d231078c8d8dfcd78f704c48c5e64c9a1402f3ebe" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 2665, sha256: "30dce92b1b84bacc7332b10b3fead7b3bdbe7926d35143c3ab8e75e57ead3d30" },
		{ size: 2705, sha256: "0826405a62662f3d8e0536a50d879faf68d50af64bccedfa9db81228a30da75a" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 2549, sha256: "2449d2e5ceb709867e8d3b318ab43cc2a9c0accfb9e3f72d85d8b4036a56da3d" },
		{ size: 2588, sha256: "53c827d54267d6190653db8e0e92ceeca9bbd0a928f9724dac50210c2fa832e6" },
		// v1.13.4 pristine seed (LF and CRLF checkout variants)
		{ size: 2110, sha256: "ea893333fc128a760455bb4eaac3ee2d384163f40950fca2c201b41860bd9d8a" },
		{ size: 2145, sha256: "04f2167437081d69806a704238411275006df98e6ee902bc0a8cb6eb81b0ef14" },
		// v1.14.0–v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 1636, sha256: "c35e053ef8578d93b1aa2efa4ecb97138ef84542f9cd7b524b1c7a267c4fdc05" },
		{ size: 1665, sha256: "0c8dd4e637570aa82b25070a9027a2f46bda25a25f2195d06df0ccb6d98bb211" },
	],
	"personas/verify.md": [
		// Earliest seeded Verify, v1.1.0–v1.6.3 (LF and CRLF).
		{ size: 1539, sha256: "65085d38f8045b9d9e2e5664d179376ac88e68aff21534745d74f1e2c7f690e8" },
		{ size: 1562, sha256: "08cf4510e8756facbd3f309d8380ee9b8f5e54879bf9b994790a58920e3e4525" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 2866, sha256: "c33f2ceb280d793139c314742ceb2088555211f663cc949a655c6a8bd0638f85" },
		{ size: 2910, sha256: "a89b0f880793235d82015a18a4aed484dac925cf2f4ea426b4a9a664e34e89eb" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 2561, sha256: "4b657ea6aafa627fe13af5e37728c3f279d96d2646ebd56e1c18cd39219e3df4" },
		{ size: 2602, sha256: "8e94f788fc9e89b232e0268bc94ea317ba767363def80b035834cd2e75e0dace" },
		// v1.13.4 pristine seed (LF and CRLF checkout variants)
		{ size: 1927, sha256: "4c670aba28ce15937d60074ec4ac7d50f6db3cccf137b60d9758627d69e82a0f" },
		{ size: 1955, sha256: "9696278c243f83c9e8ee5f128faacebb8a89f85464b2c182f1bb77365a6d5643" },
		// v1.14.0–v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 2127, sha256: "d17d2f73f13388f1c92a13045b7a6d1032aa6b710ab4147dfc2eacd27f07a522" },
		{ size: 2158, sha256: "7e26e68b77793e7349a2945f7674d5a116e3d1cfc5299e038d7b3a468e977ab2" },
	],
	// v1.7.0–v1.17.1 pristine seeds (LF and CRLF checkout variants); these two had no row before.
	"personas/judge.md": [
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 1203, sha256: "f1bcc4c691297b80dc80efced78a285161826a6a531d4cb0b6b845f3603738da" },
		{ size: 1229, sha256: "c0ae3ed3fd4a70792f0a62a1db3b465717be206daf9d62a07a82c9e9f0497637" },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 1139, sha256: "1ab10782484a21d3a57f14886e7b21a4c0dad068871884c34edb2a0e9950db99" },
		{ size: 1163, sha256: "b3ebaa078345ce72a4e4cc22d0fe04e561bfe9971db914fb03244544862b5ea6" },
		// Pristine experience refresh before tool preferences (LF and CRLF).
		{ size: 1113, sha256: "aef5a26b3294758e60bf8ee2944fdc3c7d6bd8d58a2f050b76b53cb3458e80df" },
		{ size: 1136, sha256: "5ff3f4580943377385440d04b2623edbc51f949d8336f533ad96888c0cfdfd1e" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 2435, sha256: "e509f8f8368c427010245c771ea13dfc9d1c02933b51ba357acb8f58a56b12c1" },
		{ size: 2472, sha256: "d1c060657838526705e7518d72566df40ff4f40254dc7f3617e663b85a1f5983" },
		{ size: 1778, sha256: "2f8c987de59d0f2aac6bdb62f556fc5937605d1036b4a42c8ada7a48461d4710" },
		{ size: 1810, sha256: "3f0287dd7052f1f0bc65b40dc3af52847c0e5b2295cfcb4001ebe345b9e3fadc" },
	],
	"personas/magi.md": [
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 1027, sha256: "8bb42369506011d4b300ab6f418c51113427ef99b69178ef2bc8b43fb124d655" },
		{ size: 1050, sha256: "16acb3019ee786f0b5ab5502471862fc1d85830050ff593b70fde7d2ff1ea64d" },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 999, sha256: "8c4c9d75ecc6dc5bcc5b20f12abf62e847e80e705d5d449132dd5b853e582939" },
		{ size: 1021, sha256: "a77f6e4e7f5dde1a4de70621e43c2a07e1fb332fc9698f60f55d1c8e22b9a0a7" },
		// Pristine experience refresh before tool preferences (LF and CRLF).
		{ size: 973, sha256: "090c80dba19c8fafeb1f383d966566e46cfe25456bc30907a18f9eec80f5892b" },
		{ size: 994, sha256: "1eb76f1bf5b013141add4ed3345b4dd54940e80e80a9da6e1af453d00ac1fc41" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 2711, sha256: "efd773e75e938aa7c118eb4c7e4e6db45d0a3154f08d44f92e303bb318695def" },
		{ size: 2750, sha256: "99edeae6d5af864e0d1423e2c70d74d4e753544f51c9350ca176e41096288927" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 2462, sha256: "c6e33eb98cd73f31e0d24784782466a8752efde4ec510c9b8f643b12b6f0be0e" },
		{ size: 2499, sha256: "78d205a3291bfb26cfad8a1eec9bed7e19b3445aa81d6e9644427f1ae30ccd04" },
		{ size: 2361, sha256: "a608fc26a13070fad79b84f9d1a5f39fd3b760aefb98732f1f95134a89cd0366" },
		{ size: 2402, sha256: "0b24f01d93517d5fc56a7318d374ee679fa146e919e86e753f422f9f10a37bda" },
		// v1.18.1 pristine seed, before the core roles were renamed to English (LF and CRLF).
		{ size: 2720, sha256: "fb24616f7c92163e2c632e6d084b344baf2e76a7b28418808f7e8243ad61a640" },
		{ size: 2759, sha256: "4c53cd5022266863ff979b07a6ab5786c0c6eaf6397d0d350d84a3d5d076ec3a" },
	],
	// The MAGI cores gained `purpose:` (their verticalization) in v1.10.6. Agents are seeded COPIES,
	// not a live layer read from the package, so without these an existing install keeps three cores
	// that render as bare names — the label feature would ship inert for everyone who already has them.
	// Each core lists v1.0.0–v1.10.5, then v1.11.0–v1.14.0 (adds the confidence tie-break paragraph).
	"agents/melchior.md": [
		{ size: 1503, sha256: "aa7a69296640f1023e00e2f2285b12cfdee158bb89f7b0b3d8c03a6317de9508" },
		{ size: 1523, sha256: "8a78c1ff201d728187fe19f19ea5f62f2d02f67c5cc5c3a9e5255c8776cbe74d" },
		// v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 1747, sha256: "43ab5f65ecb89260c09b7e33daef3b68b1bc1c60c81b73b245fdf9984f601044" },
		{ size: 1779, sha256: "6b4dcc0cc7416ac9a4543b7330edaeefb29b1006cc5e67b86f15ca94c4eaaf24" },
		// v1.18.1 pristine seed, before the core roles were renamed to English (LF and CRLF).
		{ size: 1459, sha256: "fe0acd1b1644c61cd3f57bfe6d936895aecf19273066a5db0ef349ce9baeec0e" },
		{ size: 1486, sha256: "4f6404a188d02ffa89241739c7a97aa14399753845a149999035fbf15d820107" },
	],
	"agents/balthasar.md": [
		{ size: 1527, sha256: "27273ed49ea265f528efad4724e6abec6d051fa60d1f4fa678982e7383364981" },
		{ size: 1549, sha256: "9e91de81e76dc6fab13ed5a6d0c26319ca89da8da6fb5c71c8d852fcb86b73f0" },
		// v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 1773, sha256: "6716f5c68f2eb0bc1e72b33cef3e78b062efa07a01d12edb95e671a482832753" },
		{ size: 1805, sha256: "baafecc02b01c962bfc933b3f3f768808d541c85b0e01b29f6ff04a710f6d716" },
		// v1.18.1 pristine seed, before the core roles were renamed to English (LF and CRLF).
		{ size: 1474, sha256: "c0fddc597de0c052bc8051207f5355624913d71c13ea4259479ad4f0e5a61c3f" },
		{ size: 1501, sha256: "2d319ce458f793a5557c82aa8d11bb72a76f5c6bcd5b0c4fc8152b2b5e8db91b" },
	],
	"agents/casper.md": [
		{ size: 1508, sha256: "5074341b7e1ae7e9a44bc71de0405a17ccb404eacfaeb2fcf40f2ac4c23828ea" },
		{ size: 1531, sha256: "97f2fd367b7c13bfaec39d9bd61065023ef501a519d95e516e39842c487f9427" },
		// v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 1832, sha256: "32effd595231b7bb6ce6af01c87108bb030d489cc8758946206161e148e270e4" },
		{ size: 1865, sha256: "9d22349de3252074ba7d1482ee942c36e384181939ec71f1fddfd4c527d3d436" },
		// v1.18.1 pristine seed, before the core roles were renamed to English (LF and CRLF).
		{ size: 1554, sha256: "5c7ce9b5e3e4177c52cae544cd2ae614c7ee4b9a18669b5b1ae682d64447b2ab" },
		{ size: 1581, sha256: "ba04dfb0be41dbd9de86f15fa44c5f91a2e98e5057fb3069222d91b97af43b37" },
	],
	// Current pristine seed before the compact-digest/reusable-artifact prompt update (LF and CRLF).
	"agents/research.md": [
		// v2.0.0 pristine seed (LF and CRLF).
		{ size: 2334, sha256: "e94b3014c4763479872e73c9c74f71fe4512e4ad736a2358a41b54bcb8e69bdc" },
		{ size: 2357, sha256: "3ac1d6b51232dbc68e3197e205f651ef38b9f4d412c77c6feb423f26c92b89d9" },
		{ size: 3771, sha256: "6d084d11c84a594ddac0986bcf81aea6e5768b9df18196fedc8715bfd3f1eb16" },
		{ size: 3825, sha256: "768899c4c9a5f60a8ff18602d7ee5a696414fd35a8d53e6ae2cc9dfa41d7a88f" },
		// v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 4132, sha256: "bb35ec537ae654bf60e8552721dfd797db34b5dd5f623b23a95adf2cd72c70e0" },
		{ size: 4190, sha256: "b579b08e6a9035b8ec9e55166f7bbe3dd11d421edca4e0df6146ceff4fe3d459" },
	],
	// v1.14.1 pristine seed (LF and CRLF checkout variants).
	"agents/evidence-verifier.md": [
		{ size: 1465, sha256: "428be556abbbd530826631ef255cd7effa3484b00b0c7c35877e8b0c9a786aef" },
		{ size: 1487, sha256: "5e4b2b41700bf7b669769f40dd5e98b41db0d708e1dec75697d06fd6abeaa2a1" },
		// v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 1560, sha256: "4fa0af121789e4408bde6ae1d8ced73c7b42adf31e4bf48121621e1047b09861" },
		{ size: 1583, sha256: "3156e4748dc32bfd0d4699054a0a8407f7110270ce717af774d54d34d0e98d13" },
	],
	// v1.17.1 pristine seeds (LF and CRLF checkout variants); these four had no row before.
	"agents/operator.md": [
		// v2.0.0 pristine seed (LF and CRLF).
		{ size: 3128, sha256: "810ba491a1749e0ce807ef0df359bfcd9b7c98300bbe0cb8e8f1a56d0c088bac" },
		{ size: 3150, sha256: "17a3737674bc86e4eafc453514499c8b8c1ebfca4990a72bb293dfdf099d7d69" },
		{ size: 4598, sha256: "be7a18654c6106c8fa3be9694c75ef375d17bf13789bfce9ed1f76012d646d59" },
		{ size: 4661, sha256: "9031054af66bca2b726536e5348f6d0223f66bb7b544cc256457b015d55c850f" },
	],
	"agents/reviewer.md": [
		// v2.0.0 pristine seed (LF and CRLF).
		{ size: 2588, sha256: "b4ee372029a73d06ddfcd462041377ce3609761a698e1ff544905a53d9a969fb" },
		{ size: 2618, sha256: "f663c6b684fc2445c0f066f98f51cc885b6e4b5bda346b49fd4c60e9737ff7e0" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 2574, sha256: "28b4282286c1b74164c3b24e6201513b696b3be86dca38e563aa31a957ba2871" },
		{ size: 2604, sha256: "4d8605a637d4e1787690be8ef991eff7e840eb5167da628d2e95f1986c95a987" },
		{ size: 3427, sha256: "8570b80e48a2b44dc364f7a41b3cd06741507329d91b0b9d7e1b716e7eaf7ee2" },
		{ size: 3476, sha256: "73f404259730719051f8e9aedb17ddd398304ed40068128cd97eae3a884b0912" },
	],
	"agents/scout.md": [
		// v2.0.0 pristine seed (LF and CRLF).
		{ size: 1290, sha256: "5f7eccb6b1876931d01dcf2f1829ca00ddaaae17565c53e11da2b899a89365a8" },
		{ size: 1312, sha256: "9d8462c8bb1cb02ba19899554a57e9699c6a001ed8227a8bb9de58303b2296b8" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 1276, sha256: "8ba1a09175ccb5994286730f60596acc9bc3096a973f729ade0b689d8a960501" },
		{ size: 1298, sha256: "6bdc361d3473dd8f7088a742fdcd0774ad38a85ab775c79392730bccaed7f457" },
		{ size: 1341, sha256: "ffea9fe3643dbc0e5dea8ffc0722f41050374daed33e7f3a46378de36a630a62" },
		{ size: 1364, sha256: "425b8ef2c1141b602b2f67e47224f855a8a11f936affd4429272347678de8b58" },
	],
	"agents/architect.md": [
		// v2.0.0 pristine seed (LF and CRLF).
		{ size: 1394, sha256: "8543547f3869b75f9bd8af6bb0c17cdf2a35184df24eb156b232416daf538e89" },
		{ size: 1415, sha256: "c690d18bf745c871b41571603fe27c1bf58efab2d3d2a19a196d2b2cb3ad373c" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 1380, sha256: "907d1edb8e31a2fca66cee3a7508b88ea14275f36c7d272e3dd1a865813014fc" },
		{ size: 1401, sha256: "1fd36722b5c3834fec27eb139a78abbf928a3efb04e6d57ac8137b10cb14ed90" },
	],
	"agents/verifier.md": [
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 1979, sha256: "eeb8f50e21bd1f8ca3d821d45a9b99b37f21c2987bce7c93d647666054245c2e" },
		{ size: 1998, sha256: "66aa4b460b1183a0448fa7b210fc2308da37ce62f8e588dbbbda0bf53c0d2bb7" },
		// v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 1037, sha256: "ce8f161b1879084b336e2f24495a82aba7279f099b450852ba02db8b4850def5" },
		{ size: 1058, sha256: "78d7c9e7e6d961b0005d216968196dea28b8ef09a8ccd52b0f7a4de97754a800" },
	],
	"personas/elite.md": [
		// v1.21.2 pristine seed (LF and CRLF).
		{ size: 11259, sha256: "cb760440f16bccd0683b32e45ebd0d7ed0f5d5d8b1924f0d978e5b2fb7b445f2", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{ size: 11427, sha256: "2c812bff2147c0f0ae582c1975b9643b101c5e053ad14ac946d154a5a8adc19d", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 11478, sha256: "e7978944d34be62a74df01403a119b5b026db122984b9d5fd09fa593d4e4f855", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{ size: 11640, sha256: "ac5b33f6efd787f7e1b4987acf3e394b05aaeebb4c51d293d3b677f114075fca", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 11139, sha256: "be1992e044389ead438744001fb4bdcb4a510d0cd7fc6f8e40f9edf287c98052", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{ size: 11296, sha256: "e99f738ef6dc7b3312e839cec381f1cefe0da2f710d8d54d7c694d17de5fec59", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 11080, sha256: "dd387fce3c17e871b198126cb1173dac13524115268aa17f0e4fa4c20c625489", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{ size: 11236, sha256: "c71d3e96fe3d1b2bc883e972e40d9c9c6f2dd3c36a5f0a7b616b308338ccba0f", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 17767, sha256: "187d854e1a920a04c86964c15b7832e3c17e75e04c053f0efee11011e749b262", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{ size: 18025, sha256: "38d0c7d610f8163521237ed0a0b037b8c74716d58360f5c77f09440e4ef0cb2f", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		// v1.17.2 pristine seed (LF and CRLF checkout variants).
		{ size: 17580, sha256: "5a45759f0c94ea090c8a537c59a6549449ed089d0f02fac9a09ba14b01a09ff2", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{ size: 17835, sha256: "425e0f4fbeb855a788706eb278db4ed4c1026c59bedcca9768c258966ede1654", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{
			// v1.0.0
			size: 10489,
			sha256: "a898364924b2f8fd2a60e8bd170650bc851c972f330f51f351be7390986629de",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.1.0
			size: 10325,
			sha256: "c3d9f969ad31bb6ecb2fef5ccc9e30fc88bfd8a215a865b91c66496976af78aa",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.2.0–v1.3.0
			size: 11162,
			sha256: "df2b01eed543eee7064006611e84c08e9c01498d7d18b37b1cd596bf604801ed",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.4.0
			size: 12001,
			sha256: "2aca09540abadfaebe4cd52a0803b31694406b9a5795419c43a52a92d53068c9",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.5.1–v1.5.2
			size: 12043,
			sha256: "a37f8130c04ab404101a36a145dcf5c27f91e5204562af15addd592849113ec7",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.6.0–v1.6.1
			size: 12739,
			sha256: "e688c82b41f8a6d0040c9c9523e7c109c2e3585194af1b43b99b8629be339eda",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.6.2–v1.6.3
			size: 13994,
			sha256: "3e1e841da9ddb0c478cbe5e3238fbf17ea032b07c03f319da5b45a1b1add59b2",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.7.0–v1.8.1
			size: 15970,
			sha256: "073f3c05f134df5d5daf8cd05df51dc15916300977a19d8b6dda3c8dd36abd1c",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.9.0–v1.10.5: migrate only untouched copies to the current hardened prompt.
			size: 16521,
			sha256: "e0ab767934b62e25e712ec31ebbc97dc780dff93d2e3855181f8bbe0086a4940",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.11.0–v1.12.1
			size: 18267,
			sha256: "dbe4a4da34338e4210b5abf9a902b4c56bba31eced1f00eb775e30b25ee37b90",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.12.2–v1.14.0
			size: 19312,
			sha256: "a817f6e76164a142a15ec843978942e31ab765ae463bdded3966c0863d010894",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			// v1.14.1 pristine seed (LF and CRLF checkout variants).
			size: 19417,
			sha256: "e64985de2708ef0715aa01b555f7e322b97b6dfbceca3c26913949f2c4e69f98",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		{
			size: 19673,
			sha256: "69be3a81b6b20ff51e21f8a6730049a5f740dd00c069f21d1a5a2184fda97f24",
			requiredAdditions: ELITE_REQUIRED_ADDITIONS,
		},
		// v1.14.2–v1.16.1 and v1.16.2–v1.17.1 pristine seeds (LF and CRLF checkout variants each).
		{ size: 19575, sha256: "7a349e63abc07c60c3937eb01005c0567e27327ec13a79550fcfe7deb5f87630", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{ size: 19831, sha256: "7b078a2b2c2339df1169351fd58c97d5e99e4b33bff00c43229e566f0a737701", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{ size: 19585, sha256: "23146654476bc477c48ce972b13566a31198c41c1aa051540d25cfb45394ab9d", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
		{ size: 19841, sha256: "2751df2d27066c1d7398be3cc4d72abc4ecba01fb757c34b949bf74d64154dcb", requiredAdditions: ELITE_REQUIRED_ADDITIONS },
	],
	"personas/reverser.md": [
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 2944, sha256: "ece51da29ce0eccdb6cc6d645e605d3b60e12388e612c39cdfa936352697f186" },
		{ size: 2969, sha256: "339b0be69dbee28b23a5e01db71c1d33091f3454b52d19aeefd47791df1b747c" },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 2929, sha256: "865231add90245e43def4eb497a15eed6939a78e3f2b1a0d14543ce844751915" },
		{ size: 2954, sha256: "0e29796686570dc94e6e4019914c879f37f1731295d5bf627ca707c6c325bf6f" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 2882, sha256: "33173b6661d0d72047390fbbb8ebcb0348c3e273da2f369751a3f6da90ab3241" },
		{ size: 2906, sha256: "a6c52326ea809d1ab35d7d2cbfd27fc558d18e936a87ca1c727b91289bf1b627" },
	],
	// Live-peer collaboration landed in v1.12.2. Without these, a seeded copy from 1.7–1.12.1
	// (and the two earlier untouched hashes) keeps the pre-collaboration prompt forever.
	"personas/swarm.md": [
		// v1.21.1 pristine seed (LF and CRLF).
		{ size: 1439, sha256: "c5aacccef63086e3278237377e19b9e29396f65ab46da05617b1427dd4924415" },
		{ size: 1469, sha256: "4cb4d5020951cb3e04bb9d64dc90560ef5e23f30d954d0c4c2f848426558be3b" },
		// v1.21.0 pristine seed (LF and CRLF).
		{ size: 1332, sha256: "357b0ff03de7461d28d58a8efe0a0eccfa8cfd4be4f84ea9094a58de919ddbed" },
		{ size: 1361, sha256: "266b5c46ab3f065ba220287ec688cbbe52eabec495f2adeb744a63c124c589de" },
		// Pristine experience refresh before tool preferences (LF and CRLF).
		{ size: 1300, sha256: "158e4700f4785d4a69795530f198e877ee197aadfec94632acb05997de93c4d5" },
		{ size: 1328, sha256: "568a2c35047e3a3c0ba46adcd2274e27d1de9f71f0cf7f62d630de34e7ed61c4" },
		// v1.20.2 pristine seed (LF and CRLF).
		{ size: 2998, sha256: "e9ae3ae8973a44b79d369c7b48700db85ab0ba2e1c869fcf79dff15195ca82a9" },
		{ size: 3044, sha256: "f40d3f8c08c555362cc3f1a264c29c6dfc1a8e51fcb4da5df0861fad7ae25f2a" },
		// v1.17.6 pristine seed (LF and CRLF checkout variants).
		{ size: 3003, sha256: "0e99ce86374b81abdf4577bb5fe661f0cd336a7b12239e914656906c850d93d7" },
		{ size: 3051, sha256: "da9e3f8ed7a667d1d19573bf936b6893016553b4eaf6826874f49b2cee4b9320" },
		// v1.17.2 pristine seed (LF and CRLF checkout variants).
		{ size: 2694, sha256: "72d17416941edb6f31ca86cff1de6fa6d85c5ba7ae0cd269d104c770c9e42bf2" },
		{ size: 2737, sha256: "303ddc6bd44f2f909765d99d8f753136dae9d8a635616d6e65523814e06131a1" },
		// v1.13.4 pristine seed (LF and CRLF checkout variants)
		{ size: 2729, sha256: "3d5060277ecaec717e87beb8d95b0fe9f3dc70fe5f0192823aa79b55f9e49507" },
		{ size: 2768, sha256: "b81910521e05d62e06abaf0f2a89bd18ad252ba968bb296cc85dea973028e7a5" },
		// Current pre-Exocom-scope prompt (LF and CRLF checkout variants).
		{ size: 2188, sha256: "bb7bfcc03f4b5239fb8dcd3552ee517ed3e0a8238edf05e21303085022f4018b" },
		{ size: 2220, sha256: "5c0d332d389e2ff59a79f0ca0a28c05424da9b2194fe78a78c667606e9ff806d" },
		{ size: 1857, sha256: "77de7f590fdede6ede4848be11b39fb16bfb4733687ac1b1244cc59e626874c6" }, // v1.1.0–v1.4.0
		{ size: 1955, sha256: "b7a7caa38c4d31c8cc27b85eb7facbf2339a024ad8d4cd2ba681a2a885de7646" }, // v1.5.1–v1.6.3
		{ size: 2285, sha256: "985a1c5455b2c81537a55b31daed216d7f67a897b3b2d5bde35d64f3779d6fe4" }, // v1.7.0–v1.12.1
		{ size: 2360, sha256: "ae0cfe758d9e1b9a4d2d4bad151999418e10e8291226764e7d155b44ce8ff5ea" }, // v1.14.0–v1.14.2
		// v1.15.0–v1.17.1 pristine seed (LF and CRLF checkout variants).
		{ size: 2570, sha256: "3e6537f555d35b396041166d38da5cb397e076d00c258e25992d2e6abb8a37ef" },
		{ size: 2608, sha256: "c54acac4f88a1dfbe7b21eb3c4bcea658896f953ea8de5d592bc06d2ad0f312a" },
	],
};

export interface SeedMigrationResult {
	/** Absolute user paths upgraded from an exact, known-pristine old default. */
	migrated: string[];
	/** Removed defaults whose installed bytes still matched a shipped version. */
	retired: string[];
	/** Absolute user paths installed as required additions during an eligible migration. */
	installed: string[];
	/** Absolute user paths intentionally left alone (edited, unknown, absent, or unchanged). */
	skipped: string[];
	/** Absolute paths that could not be inspected or replaced safely. */
	warnings: string[];
}

export interface SeedMigrationOptions {
	/** Override the built-in allow-list in tests or for a future explicitly supported release. */
	legacyDefaults?: Readonly<Record<string, SeededDefaultEntry>>;
	/** Filesystem seams for bounded inspection and no-clobber replacement tests. */
	io?: SeedMigrationIO;
	/** Test-only race hook, called after the old target is moved to backup and before install. */
	beforeInstall?: (target: string, backup: string, staged: string) => void;
	/** Test seam for making the random staging suffix deterministic. Production uses randomUUID. */
	idFactory?: () => string;
}

export interface SeedMigrationIO extends SeedFileIO {
	copyFile?: (from: string, to: string, flags?: number) => void;
	link?: (from: string, to: string) => void;
	rename?: (from: string, to: string) => void;
	remove?: (path: string) => void;
}

interface ResolvedSeedFileIO {
	lstat(path: string): SeedFileStat;
	open(path: string): number;
	fstat(fd: number): SeedFileStat;
	read(fd: number, maxBytes: number): Buffer;
	close(fd: number): void;
}

/** Read through a descriptor into a fixed allocation. A file that grows after `fstat` can fill at
 * most expected-size + one byte, which is enough to reject it without ever loading the growth. */
function readBounded(fd: number, maxBytes: number): Buffer {
	const buffer = Buffer.alloc(maxBytes);
	let offset = 0;
	while (offset < maxBytes) {
		const read = readSync(fd, buffer, offset, maxBytes - offset, offset);
		if (read === 0) break;
		offset += read;
	}
	return buffer.subarray(0, offset);
}

function resolveLegacyIO(io: SeedFileIO): ResolvedSeedFileIO {
	return {
		lstat: io.lstat ?? lstatSync,
		open: io.open ?? ((path) => openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))),
		fstat: io.fstat ?? fstatSync,
		read: io.read ?? readBounded,
		close: io.close ?? closeSync,
	};
}

interface FileFingerprint {
	dev: number;
	ino: number;
	nlink: number;
	size: number;
}

function fingerprint(stat: SeedFileStat): FileFingerprint {
	return { dev: stat.dev, ino: stat.ino, nlink: stat.nlink, size: stat.size };
}

function sameFingerprint(left: FileFingerprint, right: FileFingerprint): boolean {
	return left.dev === right.dev && left.ino === right.ino && left.nlink === right.nlink && left.size === right.size;
}

function safeLegacyShape(stat: SeedFileStat, expectedSize: number): boolean {
	return stat.isFile() && stat.nlink === 1 && stat.size === expectedSize;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

type SeedInspection =
	| { kind: "legacy"; fingerprint: FileFingerprint; spec: SeededDefaultSpec }
	| { kind: "skip" }
	| { kind: "warning"; detail: string };

interface ResolvedSeedMigrationIO extends ResolvedSeedFileIO {
	copyFile(from: string, to: string, flags?: number): void;
	link(from: string, to: string): void;
	rename(from: string, to: string): void;
	remove(path: string): void;
}

function resolveSeedMigrationIO(io: SeedMigrationIO): ResolvedSeedMigrationIO {
	return {
		...resolveLegacyIO(io),
		copyFile: io.copyFile ?? copyFileSync,
		link: io.link ?? linkSync,
		rename: io.rename ?? renameSync,
		remove: io.remove ?? ((path) => rmSync(path, { force: true })),
	};
}

function seededDefaultSpecs(entry: SeededDefaultEntry): readonly SeededDefaultSpec[] {
	return Array.isArray(entry) ? entry : [entry as SeededDefaultSpec];
}

/** Inspect one explicitly allowlisted target through a bounded descriptor. Unrelated user files
 * never enter this function: the migration loop is keyed only by the explicit allow-list. Multiple
 * historical digests of the same size share one bounded read. */
function inspectPristineSeededDefault(path: string, entry: SeededDefaultEntry, io: ResolvedSeedFileIO): SeedInspection {
	let before: SeedFileStat;
	try {
		before = io.lstat(path);
	} catch {
		return { kind: "skip" };
	}
	const candidates = seededDefaultSpecs(entry).filter((spec) => safeLegacyShape(before, spec.size));
	const expectedSize = candidates[0]?.size;
	if (expectedSize === undefined) return { kind: "skip" };
	let fd: number;
	try {
		fd = io.open(path);
	} catch (error) {
		return { kind: "warning", detail: `open failed: ${errorText(error)}` };
	}
	try {
		const opened = io.fstat(fd);
		if (!safeLegacyShape(opened, expectedSize) || !sameFingerprint(fingerprint(before), fingerprint(opened))) return { kind: "skip" };
		const bytes = io.read(fd, expectedSize + 1);
		const after = io.fstat(fd);
		if (!safeLegacyShape(after, expectedSize) || !sameFingerprint(fingerprint(opened), fingerprint(after))) return { kind: "skip" };
		// The sentinel byte rejects growth without ever hashing/retaining unbounded user data.
		if (bytes.byteLength !== expectedSize) return { kind: "skip" };
		const digest = createHash("sha256").update(bytes).digest("hex");
		const matched = candidates.find((spec) => spec.sha256 === digest);
		if (!matched) return { kind: "skip" };
		return { kind: "legacy", fingerprint: fingerprint(after), spec: matched };
	} catch (error) {
		return { kind: "warning", detail: `inspection failed: ${errorText(error)}` };
	} finally {
		try {
			io.close(fd);
		} catch {
			// A descriptor close failure cannot make an inspected file safe to replace.
		}
	}
}

function isMissing(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Place `from` at `to` without ever replacing an existing entry (EEXIST propagates). A hard link
 * does it atomically; a filesystem without hard links (exFAT, some network shares) gets an
 * exclusive copy instead of losing the file. */
function placeExclusive(from: string, to: string, io: ResolvedSeedMigrationIO): void {
	try {
		io.link(from, to);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
		io.copyFile(from, to, constants.COPYFILE_EXCL);
	}
}

function restoreBackupIfTargetMissing(target: string, backup: string, io: ResolvedSeedMigrationIO): boolean {
	try {
		// Exclusive placement: an edit that arrives during recovery must keep its name and contents.
		placeExclusive(backup, target, io);
		io.remove(backup);
		return true;
	} catch {
		return false;
	}
}

type AdditionInstallResult = { kind: "installed" | "present" } | { kind: "failed"; detail: string };

function userAgentTarget(userDir: string, relative: string): string | undefined {
	const normalized = relative.replaceAll("\\", "/");
	if (!normalized.startsWith("agents/") || normalized.includes("/../") || normalized.endsWith("/..") || normalized.includes("/./")) return undefined;
	const name = normalized.slice("agents/".length);
	if (!name || name.includes("/")) return undefined;
	return join(userDir, "agents", name);
}

function installMissingAddition(
	source: string,
	target: string,
	io: ResolvedSeedMigrationIO,
	idFactory: () => string,
): AdditionInstallResult {
	try {
		io.lstat(target);
		return { kind: "present" };
	} catch (error) {
		if (!isMissing(error)) return { kind: "failed", detail: `target inspection failed: ${errorText(error)}` };
	}
	const staged = `${target}.pi-persona-migrate-${process.pid}-${idFactory()}.tmp`;
	let stagedOwned = false;
	try {
		try {
			io.copyFile(source, staged, constants.COPYFILE_EXCL);
			stagedOwned = true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return { kind: "failed", detail: `staging path already exists; preserved: ${staged}` };
			return { kind: "failed", detail: `staging failed: ${errorText(error)}` };
		}
		try {
			placeExclusive(staged, target, io);
			return { kind: "installed" };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return { kind: "present" };
			return { kind: "failed", detail: `install failed: ${errorText(error)}` };
		}
	} finally {
		if (stagedOwned) {
			try {
				io.remove(staged);
			} catch {
				// The addition is already linked; a stale temp is recoverable and diagnosed by parent.
			}
		}
	}
}

/**
 * Upgrade bundled resources whose user copy is byte-for-byte one of the explicitly
 * known pristine defaults from an older release. This operation is intentionally separate from
 * {@link seedDefaults}: normal seeding preserves every existing file, while activation may call
 * this function once to pick up a security/behavioral default without overwriting user work.
 *
 * The target is checked as a single-link regular file before and after reading, and is checked
 * once more immediately before replacement. A changed file, symlink, hard-link, missing asset,
 * or replacement error is skipped/reported rather than overwritten. The result is suitable for
 * `/doctor` and activation diagnostics; this function never throws for a per-file race.
 */
export function migratePristineSeededDefaults(
	bundledDir: string,
	userDir: string,
	options: SeedMigrationOptions = {},
): SeedMigrationResult {
	const migrated: string[] = [];
	const retired: string[] = [];
	const installed: string[] = [];
	const skipped: string[] = [];
	const warnings: string[] = [];
	const legacyDefaults = options.legacyDefaults ?? LEGACY_SEEDED_DEFAULTS;
	const io = resolveSeedMigrationIO(options.io ?? {});
	const idFactory = options.idFactory ?? randomUUID;
	for (const [relative, entry] of Object.entries(legacyDefaults)) {
		const source = join(bundledDir, relative);
		const name = relative.replace(/^.*[\\/]/, "");
		const target = join(userDir, "agents", name);
		// Missing files usually mean an incomplete bundle. Only this explicitly retired
		// profile may disappear, and only an exact shipped copy in the seed directory.
		const retire = relative === "personas/verify.md" && !existsSync(source) && existsSync(join(bundledDir, "personas", "dev.md"));
		if (!retire && !existsSync(source)) {
			skipped.push(target);
			continue;
		}
		const inspection = inspectPristineSeededDefault(target, entry, io);
		if (inspection.kind === "warning") {
			warnings.push(`seed migration inspection warning: ${target}: ${inspection.detail}`);
			continue;
		}
		if (inspection.kind !== "legacy") {
			skipped.push(target);
			continue;
		}
		const spec = inspection.spec;
		let additionsReady = true;
		for (const addition of spec.requiredAdditions ?? []) {
			const additionTarget = userAgentTarget(userDir, addition);
			if (!additionTarget) {
				warnings.push(`seed migration required addition is invalid: ${addition}`);
				additionsReady = false;
				break;
			}
			const additionSource = join(bundledDir, addition);
			if (!existsSync(additionSource)) {
				warnings.push(`seed migration required addition missing from bundle: ${additionSource}`);
				additionsReady = false;
				break;
			}
			const additionResult = installMissingAddition(additionSource, additionTarget, io, idFactory);
			if (additionResult.kind === "failed") {
				warnings.push(`seed migration required addition failed for ${target}: ${additionResult.detail}`);
				additionsReady = false;
				break;
			}
			if (additionResult.kind === "installed") installed.push(additionTarget);
		}
		if (!additionsReady) {
			skipped.push(target);
			continue;
		}
		const suffix = `${process.pid}-${idFactory()}`;
		const staged = `${target}.pi-persona-migrate-${suffix}.tmp`;
		const backup = `${target}.pi-persona-migrate-${suffix}.bak`;
		let stagedOwned = false;
		const removePristineBackup = (): void => {
			// An editor can still write to the renamed inode through an open descriptor. Check again
			// after installing and keep the backup if its contents changed or cannot be verified.
			// This narrows the race, but verification and unlink are separate filesystem operations.
			const finalInspection = inspectPristineSeededDefault(backup, spec, io);
			if (finalInspection.kind !== "legacy") {
				const detail = finalInspection.kind === "warning" ? finalInspection.detail : "no longer matches the pristine default";
				warnings.push(`seed migration backup preserved: ${backup}: ${detail}`);
				return;
			}
			try {
				io.remove(backup);
			} catch (error) {
				// A locked backup must neither undo nor hide an install that already succeeded.
				warnings.push(`seed migration backup remains: ${backup}: ${errorText(error)}`);
			}
		};
		try {
			// Stage the trusted bundled bytes beside the target with exclusive creation. A stale
			// temp from a crashed prior run is never followed, overwritten, or removed by us.
			if (!retire) {
				try {
					io.copyFile(source, staged, constants.COPYFILE_EXCL);
					stagedOwned = true;
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "EEXIST") {
						warnings.push(`seed migration staging path already exists; preserved: ${staged}`);
						skipped.push(target);
						continue;
					}
					throw error;
				}
			}
			let current: SeedFileStat;
			try {
				current = io.lstat(target);
			} catch {
				skipped.push(target);
				continue;
			}
			if (!safeLegacyShape(current, spec.size) || !sameFingerprint(inspection.fingerprint, fingerprint(current))) {
				skipped.push(target);
				continue;
			}
			// Move the old inode to a recoverable backup. Installing with a hard-link below makes
			// target creation atomic-visible and no-clobber: a concurrent writer that claims the
			// path causes link() to fail with EEXIST rather than replacing its bytes. Both paths
			// are siblings, so this is same-volume on POSIX and Windows/NTFS alike.
			io.rename(target, backup);
			if (!retire) options.beforeInstall?.(target, backup, staged);
			const backupInspection = inspectPristineSeededDefault(backup, spec, io);
			if (backupInspection.kind !== "legacy") {
				if (!restoreBackupIfTargetMissing(target, backup, io)) warnings.push(`seed migration backup preserved: ${backup}`);
				warnings.push(`seed migration target changed before replacement: ${target}`);
				skipped.push(target);
				continue;
			}
			if (retire) {
				retired.push(target);
				removePristineBackup();
				continue;
			}
			try {
				placeExclusive(staged, target, io);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") {
					// A concurrent custom edit won the path. Leave it untouched.
					removePristineBackup();
					warnings.push(`seed migration target changed during migration; preserved: ${target}`);
					skipped.push(target);
					continue;
				}
				if (!restoreBackupIfTargetMissing(target, backup, io)) warnings.push(`seed migration backup preserved: ${backup}`);
				throw error;
			}
			migrated.push(target);
			removePristineBackup();
		} catch (error) {
			warnings.push(`seed migration replacement warning: ${target}: ${errorText(error)}`);
		} finally {
			if (stagedOwned) {
				try {
					io.remove(staged);
				} catch {
					warnings.push(`seed migration temporary file remains: ${staged}`);
				}
			}
		}
	}
	return { migrated, retired, installed, skipped, warnings };
}

/** Copy the bundled defaults under `bundledDir` into `userDir`. Returns what changed. */
export function seedDefaults(bundledDir: string, userDir: string, force: boolean): SeedResult {
	const copied: string[] = [];
	const skipped: string[] = [];
	const collisions: string[] = [];
	const warnings: string[] = [];
	const listByExt = (sub: string, ext: string): string[] | undefined => {
		const dir = join(bundledDir, sub);
		try {
			return readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext));
		} catch (error) {
			if (isMissing(error)) return []; // Optional asset folder.
			warnings.push(`${dir}: ${errorText(error)}`);
			return undefined;
		}
	};
	const place = (src: string, dst: string): void => {
		// Per-file fault isolation, same posture as the migration path below: a locked or
		// unreadable destination is a warning, never an abort of the remaining defaults.
		try {
			placeFile(src, dst);
		} catch (error) {
			warnings.push(`${dst}: ${errorText(error)}`);
		}
	};
	const placeFile = (src: string, dst: string): void => {
		mkdirSync(dirname(dst), { recursive: true });
		if (!force) {
			// `existsSync` follows symlinks and leaves a TOCTOU window. Inspect the directory entry,
			// then still use exclusive creation so an editor/process that wins the race is preserved.
			try {
				if (lstatSync(dst).isDirectory()) throw new Error("expected a file, found a directory");
				skipped.push(dst);
				return;
			} catch (error) {
				if (!isMissing(error)) throw error;
			}
			try {
				copyFileSync(src, dst, constants.COPYFILE_EXCL);
				copied.push(dst);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
				skipped.push(dst);
			}
			return;
		}

		// Restore is explicitly destructive for THIS directory entry, but must never write through
		// a user symlink/hard-link. Stage complete bytes beside it and atomically replace the entry;
		// readers see either old or new content, and another link to the old inode stays untouched.
		const staged = `${dst}.pi-persona-restore-${process.pid}-${randomUUID()}.tmp`;
		let stagedOwned = false;
		try {
			copyFileSync(src, staged, constants.COPYFILE_EXCL);
			stagedOwned = true;
			renameSync(staged, dst);
			stagedOwned = false;
			copied.push(dst);
		} finally {
			if (stagedOwned) rmSync(staged, { force: true });
		}
	};

	// Personas + agents share <user>/agents. Seed personas first so a colliding basename has one
	// deterministic on-disk owner; seedDefaults returns the collision names for diagnostics.
	const personaFiles = listByExt("personas", ".md");
	const ownedByPersona = new Set(personaFiles);
	for (const f of ownedByPersona) place(join(bundledDir, "personas", f), join(userDir, "agents", f));
	// If we could not enumerate the personas, an agent could take a persona's name permanently.
	const agentFiles = personaFiles && listByExt("agents", ".md");
	for (const f of agentFiles ?? []) {
		if (ownedByPersona.has(f)) {
			collisions.push(f.slice(0, -3));
			skipped.push(join(userDir, "agents", f));
			continue;
		}
		place(join(bundledDir, "agents", f), join(userDir, "agents", f));
	}

	// contracts / presets → their own user dirs.
	for (const [sub, ext] of [
		["contracts", ".contract.json"],
		["presets", ".preset.json"],
	] as const) {
		for (const f of listByExt(sub, ext) ?? []) place(join(bundledDir, sub, f), join(userDir, sub, f));
	}

	// teams.yaml — a single merged file.
	const teamsSrc = join(bundledDir, "teams.yaml");
	if (existsSync(teamsSrc)) place(teamsSrc, join(userDir, "teams.yaml"));

	return { copied, skipped, ...(collisions.length > 0 ? { collisions } : {}), ...(warnings.length > 0 ? { warnings } : {}) };
}
