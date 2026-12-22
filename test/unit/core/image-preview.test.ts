import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { boundedBase64ByteLength, resizeRgba, renderImageCells, useNativeImagePreview } from "../../../src/core/image-preview.ts";

test("base64 admission counts padded bytes and checks the budget before scanning", () => {
	assert.equal(boundedBase64ByteLength("AA==", 1), 1);
	assert.equal(boundedBase64ByteLength("AAA=", 2), 2);
	assert.equal(boundedBase64ByteLength("AAAA", 3), 3);
	assert.equal(boundedBase64ByteLength("!!==", 0), "too-large");
	assert.equal(boundedBase64ByteLength("AAA\n", 3), "invalid");
	assert.equal(boundedBase64ByteLength("AB==", 1), "invalid");
	assert.equal(boundedBase64ByteLength("AAB=", 2), "invalid");
});

test("native preview needs explicit graphics selection inside Herdr's opaque outer terminal", () => {
	assert.equal(useNativeImagePreview("kitty", "herdr"), false);
	assert.equal(useNativeImagePreview("kitty", "HERDR", "invalid"), false);
	assert.equal(useNativeImagePreview("kitty", "herdr", "kitty"), true);
	assert.equal(useNativeImagePreview("iterm2", "herdr", "ITERM2"), true);
	assert.equal(useNativeImagePreview(null, "herdr", "kitty"), false, "host-disabled images remain disabled");
	assert.equal(useNativeImagePreview("kitty", "kitty"), true);
	assert.equal(useNativeImagePreview("iterm2", "iTerm.app"), true);
	assert.equal(useNativeImagePreview("kitty"), true);
	assert.equal(useNativeImagePreview(null, "Windows_Terminal"), false);
});

test("resizeRgba fits without enlargement and preserves RGBA", () => {
 const source = { width: 2, height: 2, data: Uint8Array.from([255,0,0,255, 0,255,0,128, 0,0,255,0, 255,255,255,255]) };
 assert.deepEqual(resizeRgba(source, 3, 3), source);
 const small = resizeRgba(source, 1, 1);
 assert.equal(small.width, 1); assert.equal(small.height, 1); assert.equal(small.data.length, 4);
 assert.throws(() => resizeRgba({...source, data:new Uint8Array(3)}, 1, 1));
});

test("downsampling retains fine lines and handles fractional pixel coverage", () => {
 const stripes = { width: 4, height: 1, data: Uint8Array.from([255,255,255,255, 0,0,0,255, 255,255,255,255, 0,0,0,255]) };
 assert.deepEqual([...resizeRgba(stripes, 2, 1).data], [128,128,128,255, 128,128,128,255]);
 const fractional = { width: 3, height: 1, data: Uint8Array.from([255,255,255,255, 0,0,0,255, 0,0,0,255]) };
 assert.deepEqual([...resizeRgba(fractional, 2, 1).data], [170,170,170,255, 0,0,0,255]);
 const cells = renderImageCells(stripes, { width: 2, height: 1, color: "truecolor", glyphs: "basic", background: [0,0,0] });
 assert.match(cells[0]!, /38;2;128;128;128m/);
 assert.equal(renderImageCells(stripes, { width: 2, height: 1, color: "none", glyphs: "ascii", background: [0,0,0] })[0], "++");
});

test("downsampling weights color by opacity", () => {
 const image = { width: 2, height: 1, data: Uint8Array.from([255,0,0,255, 0,0,255,0]) };
 assert.deepEqual([...resizeRgba(image, 1, 1).data], [255,0,0,128]);
 const transparent = { width: 2, height: 1, data: Uint8Array.from([255,0,0,0, 0,0,255,0]) };
 assert.deepEqual([...resizeRgba(transparent, 1, 1).data], [0,0,0,0]);
});

test("cell renderer limits dimensions and composites alpha on an explicit background", () => {
 const image={width:1,height:2,data:Uint8Array.from([255,0,0,255,0,0,255,0])};
 const truecolor=renderImageCells(image,{width:1,height:1,color:"truecolor",glyphs:"basic",background:[0,0,0]});
 assert.equal(truecolor.length,1); assert.match(truecolor[0]!,/\x1b\[38;2;255;0;0m/); assert.match(truecolor[0]!,/\x1b\[48;2;0;0;0m/);
 assert.match(renderImageCells(image,{width:1,height:1,color:"256",glyphs:"basic",background:[0,0,0]})[0]!,/38;5;/);
 assert.match(renderImageCells(image,{width:1,height:1,color:"16",glyphs:"basic",background:[0,0,0]})[0]!,/\x1b\[[39]/);
 const ascii=renderImageCells(image,{width:1,height:1,color:"none",glyphs:"ascii",background:[0,0,0]}).join("");
 assert.match(ascii,/^[ -~]+$/); assert.doesNotMatch(ascii,/\x1b/);
 assert.deepEqual(renderImageCells(image,{width:0,height:1,color:"none",glyphs:"ascii",background:[0,0,0]}),[]);
});

test("ASCII uses the background brightness so transparent pixels remain blank", () => {
 const image = { width: 3, height: 1, data: Uint8Array.from([0,0,0,255, 255,255,255,255, 255,0,0,0]) };
 const render = (background: readonly [number, number, number]) => renderImageCells(image, { width: 3, height: 1, color: "none", glyphs: "ascii", background }).join("");
 assert.equal(render([0,0,0]), " @ ");
 assert.equal(render([255,255,255]), "@  ");
 assert.doesNotMatch(render([255,255,255]), /\x1b/);
});

type Pixel = readonly [number, number, number, number?];
function raster(width: number, ...pixels: Pixel[]) {
	return { width, height: pixels.length / width, data: Uint8Array.from(pixels.flatMap(([r, g, b, a = 255]) => [r, g, b, a])) };
}
const RED = [255, 0, 0] as const, BLUE = [0, 0, 255] as const;
const fg = (r: number, g: number, b: number) => `\x1b[38;2;${r};${g};${b}m`;
const bg = (r: number, g: number, b: number) => `\x1b[48;2;${r};${g};${b}m`;
const RESET = "\x1b[0m";
function cell(image: ReturnType<typeof raster>, background: readonly [number, number, number] = [0, 0, 0]) {
	return renderImageCells(image, { width: 1, height: 1, color: "truecolor", glyphs: "full", background });
}

test("full glyphs keep a sharp edge inside one cell with its two exact colours", () => {
	assert.deepEqual(cell(raster(2, RED, BLUE, RED, BLUE)), [fg(255, 0, 0) + bg(0, 0, 255) + "▌" + RESET]);
	assert.deepEqual(cell(raster(2, RED, RED, BLUE, BLUE)), [fg(255, 0, 0) + bg(0, 0, 255) + "▀" + RESET]);
	assert.deepEqual(cell(raster(2, RED, BLUE, BLUE, RED)), [fg(0, 0, 255) + bg(255, 0, 0) + "▞" + RESET]);
	assert.deepEqual(cell(raster(2, RED, BLUE, BLUE, BLUE)), [fg(255, 0, 0) + bg(0, 0, 255) + "▘" + RESET]);
	assert.deepEqual(cell(raster(2, BLUE, RED, BLUE, BLUE)), [fg(255, 0, 0) + bg(0, 0, 255) + "▝" + RESET]);
	assert.deepEqual(cell(raster(2, BLUE, BLUE, RED, BLUE)), [fg(255, 0, 0) + bg(0, 0, 255) + "▖" + RESET]);
	assert.deepEqual(cell(raster(2, BLUE, BLUE, BLUE, RED)), [fg(255, 0, 0) + bg(0, 0, 255) + "▗" + RESET]);
});

test("equally good splits resolve to the upper half block", () => {
	// Top/bottom and left/right leave the same error here, and both beat every other split.
	const square = raster(2, [0, 0, 0], [200, 0, 0], [0, 200, 0], [200, 200, 0]);
	assert.deepEqual(cell(square), [fg(100, 0, 0) + bg(100, 200, 0) + "▀" + RESET]);
	assert.deepEqual(cell(raster(1, RED)), [fg(255, 0, 0) + bg(255, 0, 0) + "▀" + RESET]);
});

test("quadrant subpixels average covered source pixels in premultiplied alpha", () => {
	const white = [255, 255, 255] as const, black = [0, 0, 0] as const;
	assert.deepEqual(cell(raster(4, white, black, white, black)), [fg(128, 128, 128) + bg(128, 128, 128) + "▀" + RESET]);
	// The hidden green of a transparent pixel must not bleed; the background shows instead.
	assert.deepEqual(cell(raster(2, RED, [0, 255, 0, 0]), [255, 255, 255]), [fg(255, 0, 0) + bg(255, 255, 255) + "▌" + RESET]);
});

test("full glyphs do not repeat colour escapes until the pair changes", () => {
	const image = raster(3, RED, RED, BLUE, RED, RED, BLUE);
	const rows = renderImageCells(image, { width: 3, height: 1, color: "truecolor", glyphs: "full", background: [0, 0, 0] });
	assert.deepEqual(rows, [fg(255, 0, 0) + bg(255, 0, 0) + "▀▀" + fg(0, 0, 255) + bg(0, 0, 255) + "▀" + RESET]);
	// Every row is reset, so every row has to state its colours again.
	const tall = raster(2, RED, RED, RED, RED, RED, RED, RED, RED);
	const line = fg(255, 0, 0) + bg(255, 0, 0) + "▀▀" + RESET;
	assert.deepEqual(renderImageCells(tall, { width: 2, height: 2, color: "truecolor", glyphs: "full", background: [0, 0, 0] }), [line, line]);
});

// Odd height: the last row has no source pixel under its lower half.
const MIXED = raster(3, RED, [0, 255, 0], BLUE, [255, 255, 255], [0, 0, 0], [255, 255, 0, 128], [10, 20, 30], [10, 20, 30], [10, 20, 30, 0]);
const mixed = (glyphs: "basic" | "ascii" | "full", color: "truecolor" | "256" | "16" | "none", background: readonly [number, number, number] = [0, 0, 0]) =>
	renderImageCells(MIXED, { width: 3, height: 2, color, glyphs, background });

test("basic glyphs keep the half-block output byte for byte", () => {
	assert.deepEqual(mixed("basic", "truecolor"), [
		"\x1b[38;2;255;0;0m\x1b[48;2;255;255;255m▀\x1b[38;2;0;255;0m\x1b[48;2;0;0;0m▀\x1b[38;2;0;0;255m\x1b[48;2;128;128;0m▀\x1b[0m",
		"\x1b[38;2;10;20;30m\x1b[48;2;10;20;30m▀\x1b[38;2;10;20;30m\x1b[48;2;10;20;30m▀\x1b[38;2;0;0;0m\x1b[48;2;0;0;0m▀\x1b[0m",
	]);
	assert.deepEqual(mixed("basic", "256"), [
		"\x1b[38;5;196m\x1b[48;5;231m▀\x1b[38;5;46m\x1b[48;5;16m▀\x1b[38;5;21m\x1b[48;5;142m▀\x1b[0m",
		"\x1b[38;5;17m\x1b[48;5;17m▀\x1b[38;5;17m\x1b[48;5;17m▀\x1b[38;5;16m\x1b[48;5;16m▀\x1b[0m",
	]);
	assert.deepEqual(mixed("basic", "16"), [
		"\x1b[91m\x1b[107m▀\x1b[92m\x1b[40m▀\x1b[94m\x1b[43m▀\x1b[0m",
		"\x1b[30m\x1b[40m▀\x1b[30m\x1b[40m▀\x1b[30m\x1b[40m▀\x1b[0m",
	]);
});

test("ascii glyphs and colourless output keep the previous ramp", () => {
	for (const [glyphs, color] of [["ascii", "none"], ["ascii", "truecolor"], ["basic", "none"], ["full", "none"]] as const) {
		assert.deepEqual(mixed(glyphs, color), ["*-:", "   "], `${glyphs} ${color}`);
		assert.deepEqual(mixed(glyphs, color, [255, 255, 255]), ["-*=", "@@ "], `${glyphs} ${color}`);
	}
});

test("every glyph set takes the same columns and rows, without enlarging", () => {
	// [source width, source height, max columns, max rows, columns, rows]
	const sizes = [
		[160, 40, 1, 8, 1, 1], [160, 40, 7, 8, 7, 1], [160, 40, 60, 8, 60, 8], [160, 40, 60, 20, 60, 8],
		[40, 160, 1, 8, 1, 2], [40, 160, 7, 8, 4, 8], [40, 160, 60, 8, 4, 8], [40, 160, 60, 20, 10, 20],
		[3, 2, 1, 8, 1, 1], [3, 2, 7, 8, 3, 1], [3, 2, 60, 20, 3, 1],
		[1, 1, 1, 8, 1, 1], [1, 1, 60, 20, 1, 1],
		[160, 1, 7, 8, 7, 1], [160, 1, 60, 20, 60, 1],
		[1, 160, 7, 8, 1, 8], [1, 160, 60, 20, 1, 20],
		[100, 75, 7, 8, 7, 3], [100, 75, 60, 8, 21, 8], [100, 75, 60, 20, 53, 20],
	] as const;
	for (const [w, h, maxColumns, maxRows, columns, rows] of sizes) {
		const image = { width: w, height: h, data: new Uint8Array(w * h * 4).fill(255) };
		for (const glyphs of ["full", "basic", "ascii"] as const) {
			const out = renderImageCells(image, { width: maxColumns, height: maxRows, color: "truecolor", glyphs, background: [0, 0, 0] });
			const widths = out.map(line => [...stripVTControlCharacters(line)].length);
			assert.deepEqual(widths, Array<number>(rows).fill(columns), `${glyphs} ${w}x${h} in ${maxColumns}x${maxRows}`);
		}
	}
});
