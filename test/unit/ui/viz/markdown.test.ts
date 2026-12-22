import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme, type MarkdownTransformer, type Theme } from "@earendil-works/pi-coding-agent";
import { getCellDimensions, Markdown, type MarkdownTheme, resetCapabilitiesCache, setCapabilities, setCellDimensions, visibleWidth } from "@earendil-works/pi-tui";
import { decodeBoundedPng } from "../../../../src/image/png.ts";
import { createRasterPlot } from "../../../../src/image/plot-raster.ts";
import { createVizTransformer, replaceBlocks } from "../../../../src/ui/viz/markdown.ts";

const COLORS: Record<string, string> = { accent: "10;20;250", success: "10;200;30", warning: "240;180;10", error: "240;20;20", syntaxKeyword: "10;20;250", borderMuted: "90;90;90" };
const theme = {
	name: "test", bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
	getFgAnsi: (color: string) => `\x1b[38;2;${COLORS[color] ?? "200;200;200"}m`,
	fg: (color: string, text: string) => `\x1b[38;2;${COLORS[color] ?? "200;200;200"}m${text}\x1b[39m`,
} as unknown as Theme;
const plain = new Proxy({}, { get: (_target, key) => key === "highlightCode" || key === "codeBlockIndent" ? undefined : (text: string) => text }) as MarkdownTheme;
const chart = "```viz\nline Revenue\nmonth, 2025, 2026\nJan, 12, 15\nFeb, 14, 19\n```";
const context = { messageType: "assistant", isStreaming: false, availableWidth: 60 } as const;

const keys = ["TERM", "TERM_PROGRAM", "LC_ALL", "LANG", "NO_COLOR", "PI_IMAGE_PROTOCOL"] as const;
let saved: Array<string | undefined>;
const cells = getCellDimensions();
beforeEach(() => {
	saved = keys.map((key) => process.env[key]);
	for (const key of keys) delete process.env[key];
	Object.assign(process.env, { TERM: "xterm-256color", TERM_PROGRAM: "test", LANG: "C.UTF-8" });
	setCapabilities({ images: null, trueColor: true, hyperlinks: false });
	setCellDimensions({ widthPx: 10, heightPx: 20 });
});
afterEach(() => {
	keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
	resetCapabilitiesCache();
	setCellDimensions(cells);
});

function transformer(options: { showImages?: boolean; outputPad?: number; theme?: Theme | undefined } = {}): MarkdownTransformer {
	return createVizTransformer({
		theme: () => "theme" in options ? options.theme : theme, raster: () => createRasterPlot, configuredProtocol: () => undefined,
		settings: () => ({ showImages: options.showImages ?? true, outputPad: options.outputPad ?? 1 }),
	});
}
/** Through Pi's own component, as in a session. */
function show(markdown: string, transform: MarkdownTransformer, width = 62, padding = 1, messageType: "assistant" | "user" = "assistant"): string[] {
	return [...new Markdown(markdown, padding, 0, plain, undefined, { transform: (text, availableWidth) => transform(text, { ...context, messageType, availableWidth }) }).render(width)];
}

test("a block becomes a drawing between the paragraphs around it", () => {
	const rows = show(`Sales rose:\n${chart}\nAs shown.`, transformer()).map((row) => stripVTControlCharacters(row).trimEnd());
	assert.equal(rows[0], " Sales rose:");
	assert.equal(rows[1], "");
	assert.match(rows[2]!, /^ Revenue   ━ 2025 {2}━ 2026$/);
	assert.match(rows.join("\n"), /[\u2801-\u28ff]/);
	assert.match(rows.join("\n"), /Jan .*Feb/);
	assert.equal(rows.at(-1), " As shown.");
	assert.ok(rows.every((row) => !row.includes("`")));
	assert.match(show(chart, transformer())[0]!, /Revenue/, "no empty row before a drawing that opens the message");
	assert.match(show(chart, transformer()).at(-1)!, /Feb/, "nor after one that ends it");
});

test("only closed viz fences are drawn", () => {
	const seen: string[] = [];
	const replace = (markdown: string): string => replaceBlocks(markdown, ({ source }) => { seen.push(source); return "DRAWN"; });
	for (const untouched of ["```viz\nbar\na, 1", "````markdown\n```viz\nbar\n```\n````", "```js\nviz\n```", "    ```viz\n    bar\n    ```", "`​``viz` inline", "~~~text\n```viz\n```\n~~~", "```vizier\nx\n```", "```chart.js\nx\n```", "```viz-old\nx\n```"]) {
		assert.equal(replace(untouched), untouched);
	}
	assert.deepEqual(seen, []);
	assert.equal(replace("a\n~~~viz\nbar\n~~~\nb"), "a\n\nDRAWN\n\nb");
	assert.match(replace("- item\n  ```viz\n  bar\n  x, 1\n  ```\n```viz\nhist\n```"), /DRAWN[\s\S]*DRAWN/);
	assert.deepEqual(seen, ["bar", "bar\nx, 1", "hist"], "a list indent is not part of the data");
});

test("a block that cannot be drawn keeps its source and gives the reason", () => {
	const text = show("```viz\npie Share\na, 1\n```", transformer()).map(stripVTControlCharacters).join("\n");
	assert.match(text, /pie Share/);
	assert.match(text, /Not drawn: “pie” is not a chart; use line/);
	assert.match(show(chart, transformer(), 24).map(stripVTControlCharacters).join(" "), /Not drawn: needs 30\s+columns/);
});

test("text without a block costs nothing and an unchanged block is drawn once", () => {
	let reads = 0;
	const transform = createVizTransformer({ theme: () => theme, raster: () => undefined, configuredProtocol: () => undefined, settings: () => { reads++; return { showImages: true, outputPad: 1 }; } });
	const other = "A long answer about visual charts.\n```js\nlet viz;\n```";
	assert.equal(transform(other, context), other);
	assert.equal(reads, 0);
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
	const native = transformer();
	const first = native(chart, context);
	assert.match(first, /\x1b_G/);
	assert.ok(native(`${chart}\nmore streamed text`, context).includes(first.trim()), "the same image ids, so nothing is sent again");
	setCellDimensions({ widthPx: 12, heightPx: 24 });
	assert.notEqual(native(chart, context), first, "a new font size draws again");
});

test("terminals with graphics get one image per row, aligned with the text", () => {
	for (const protocol of ["kitty", "iterm2"] as const) {
		setCapabilities({ images: protocol, trueColor: true, hyperlinks: false });
		for (const padding of [0, 1]) {
			const rows = show(chart, transformer({ outputPad: padding }), 60 + padding * 2, padding);
			const images = rows.filter((row) => /\x1b_G|\x1b\]1337;/.test(row));
			assert.ok(images.length >= 8, `${protocol}: ${images.length}`);
			const floor = rows.map(stripVTControlCharacters).find((row) => row.includes("└"))!;
			for (const row of images) {
				const text = stripVTControlCharacters(row.slice(0, row.search(/\x1b_G|\x1b\]1337;/)));
				assert.equal(text.length, floor.indexOf("└") + 1, `${protocol} padding ${padding}: the axis is straight`);
				const columns = Number(/(?:,c=|;width=)(\d+)/.exec(row)![1]);
				assert.equal(text.length + columns, visibleWidth(floor.trimEnd()), "the image ends where the axis ends");
				if (protocol === "kitty") assert.match(row, /,C=1,c=\d+,r=1,i=\d+/);
				else assert.match(row, /height=1;preserveAspectRatio=0/);
				const png = decodeBoundedPng(Buffer.from(/[;:](iVBOR[A-Za-z0-9+/=]+)/.exec(row)![1]!, "base64"));
				assert.deepEqual([png.width, png.height], [columns * 10, 20]);
			}
		}
	}
});

test("native graphics give way to characters wherever they would not show", () => {
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
	const native = /\x1b_G/;
	assert.match(show(chart, transformer()).join(""), native);
	assert.doesNotMatch(show(chart, transformer({ showImages: false })).join(""), native);
	assert.doesNotMatch(show(chart, transformer(), 62, 1, "user").join(""), native, "a user message has its own background");
	assert.doesNotMatch(show(`- item\n  ${chart.replaceAll("\n", "\n  ")}`, transformer()).join(""), native, "inside a list");
	process.env.TERM_PROGRAM = "herdr";
	assert.doesNotMatch(show(chart, transformer()).join(""), native, "Herdr announces Kitty even when it cannot show it");
	process.env.PI_IMAGE_PROTOCOL = "kitty";
	assert.match(show(chart, transformer()).join(""), native, "an explicit choice wins");
	process.env.NO_COLOR = "1";
	const ascii = show(chart, transformer()).join("\n");
	assert.doesNotMatch(ascii, /\x1b\[[34]8|\x1b_G|[\u2500-\u28ff]/);
	assert.match(ascii, /\*/);
});

test("before a session has a theme the drawing is plain, not missing", () => {
	const text = show(chart, transformer({ theme: undefined })).join("\n");
	assert.match(text, /[\u2801-\u28ff]/);
	assert.doesNotMatch(text, /\x1b\[38/);
});

test("the axis is straight in every style: Markdown must not trim a row", () => {
	for (const setup of [() => {}, () => { process.env.TERM = "linux"; }, () => { process.env.NO_COLOR = "1"; }]) {
		setup();
		const rows = show(chart, transformer()).map(stripVTControlCharacters);
		const axis = rows.map((row) => row.search(/[│┤└|+]/)).filter((column) => column >= 0);
		assert.ok(axis.length >= 9);
		assert.equal(new Set(axis).size, 1, `${axis.join()}\n${rows.join("\n")}`);
	}
});

test("a failed block cannot send commands to the terminal", () => {
	const text = transformer()("```viz a\x1b[2J\npie T\nA,\x1b[2J1\u202e\n```", context);
	assert.doesNotMatch(text, /\x1b\[2J|\u202e/);
	assert.match(text, /pie T/);
});

test("equal charts in different places do not share images", () => {
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
	const native = transformer();
	const ids = (text: string): string[] => [...text.matchAll(/,i=(\d+)/g)].map((match) => match[1]!);
	const twice = ids(native(`${chart}\nand again\n${chart}`, context));
	assert.equal(new Set(twice).size, twice.length, "Pi deletes an image by id when its row changes");
	const other = ids(native(`Before.\n${chart}`, context));
	assert.ok(other.every((id) => !twice.includes(id)));
	assert.deepEqual(ids(native(`${chart}\nand again\n${chart}\nmore`, context)), twice, "ids are stable while a message grows");
	const saved = ids(native(chart, { ...context, messageId: "a1" }));
	assert.ok(ids(native(chart, { ...context, messageId: "b2" })).every((id) => !saved.includes(id)));
});

test("an absurd cell size from the terminal cannot exhaust memory", () => {
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
	setCellDimensions({ widthPx: 10, heightPx: 100_000 });
	const start = performance.now();
	transformer()(chart, context);
	assert.ok(performance.now() - start < 1_000);
});

test("blocks that only look alike are drawn separately", () => {
	const draw = transformer();
	const one = draw("```viz bar Title\na|k|v\nA|1|2\n```", context), two = draw("```viz bar Title|a\nk|v\nA|1\n```", context);
	assert.notEqual(one, two);
	assert.match(stripVTControlCharacters(two), /Title\|a/);
});

test("a heat map keeps the background of the message it is in", () => {
	const heat = "```viz\nheat\nk, a, b\nx, 1, 2\ny, 3, 4\n```", draw = transformer();
	assert.match(draw(heat, context), /\x1b\[48;2;/);
	for (const messageType of ["user", "summary"] as const) assert.doesNotMatch(draw(heat, { ...context, messageType }), /\x1b\[(?:0|4\d)/, messageType);
});

test("no two series share a color", () => {
	const many = (count: number): string => `\`\`\`viz\nline\nx${Array.from({ length: count }, (_, i) => `, s${i}`).join("")}\n0${", 1".repeat(count)}\n1${", 2".repeat(count)}\n\`\`\``;
	for (const name of ["dark", "light"]) {
		initTheme(name, false);
		// Where Pi keeps the current theme; `getThemeByName` is not exported.
		const current = (globalThis as Record<symbol, unknown>)[Symbol.for("@earendil-works/pi-coding-agent:theme")] as Theme;
		const legend = transformer({ theme: current })(many(8), context);
		assert.equal(new Set([...legend.matchAll(/(\x1b\[38;[\d;]+m)━/g)].map((match) => match[1])).size, 8, name);
	}
	assert.match(stripVTControlCharacters(transformer()(many(8), context)), /Not drawn: .*theme/, "a theme with fewer colors says so");
});
