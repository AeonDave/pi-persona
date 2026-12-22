/**
 * Draws ` ```viz ` blocks inside Pi's Markdown. Display only: the session and the model keep the source.
 * A block that cannot be drawn stays readable, with the reason below it.
 */
import { createHash } from "node:crypto";
import type { MarkdownTransformer, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { allocateImageId, encodeITerm2, getCapabilities, getCellDimensions, renderImage } from "@earendil-works/pi-tui";
import { ansi, luminance, useNativeImagePreview, type Rgb } from "../../core/image-preview.ts";
import { terminalGlyphs } from "../../core/terminal-glyphs.ts";
import { cleanText, parseChart } from "../../core/viz/spec.ts";
import type { createRasterPlot } from "../../image/plot-raster.ts";
import { configuredHerdrProtocol, type ConfiguredImageProtocol } from "../image-preview.ts";
import type { ChartRole } from "./plot.ts";
import { isImageRow, renderChart, type ChartStyle } from "./render.ts";

export interface VizOptions {
	/** The live theme, `undefined` before a session starts. */
	theme: () => Theme | undefined;
	settings: () => { showImages: boolean; outputPad: number };
	configuredProtocol: ConfiguredImageProtocol;
	/** Loaded only where the terminal can show images. */
	raster: () => typeof createRasterPlot | undefined;
}

/** An opening fence at the start of a line, indented at most as a list item. */
const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\n]*)$/;
const LANGUAGE = /^(?:viz|chart)(?![\w.-])[ \t]*(.*)$/i;
const MENTION = /(?:`{3}|~{3})[ \t]*(?:viz|chart)(?![\w.-])/i;
const CACHE_LIMIT = 64;

/** Colors a theme keeps apart; equal ones are skipped, so neighbouring series always differ. */
const SERIES: readonly ThemeColor[] = ["accent", "success", "warning", "syntaxKeyword", "syntaxString", "syntaxVariable", "error", "thinkingXhigh", "syntaxFunction", "syntaxNumber", "syntaxType"];

/** Perceptually even colors (viridis), and blue to red through a neutral middle for values around zero. */
const SEQUENTIAL: readonly Rgb[] = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
const DIVERGING: readonly Rgb[] = [[60, 90, 200], [150, 180, 235], [235, 235, 235], [240, 160, 140], [200, 50, 50]];

export function createVizTransformer(options: VizOptions): MarkdownTransformer {
	const cache = new Map<string, string>();
	return (markdown, context) => {
		if (!MENTION.test(markdown)) return markdown;
		const style = terminalStyle(options, context.messageType === "assistant");
		return replaceBlocks(markdown, ({ source, info, indent, raw, before }) => {
			const width = context.availableWidth - indent.length;
			// Pi deletes an image by id when its row changes, so equal charts in two places need their own ids.
			const place = style.native ? [context.messageId, createHash("sha1").update(before()).digest("base64")] : [];
			const key = JSON.stringify([style.key, width, indent, info, source, ...place]);
			let drawn = cache.get(key);
			// Least recently used last out. Reuse also keeps native image ids, so nothing is sent twice.
			if (drawn === undefined) drawn = draw(source, info, indent, raw, style.build(width, indent === ""), style.margin);
			else cache.delete(key);
			cache.set(key, drawn);
			if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
			return drawn;
		});
	};
}

interface Block {
	source: string;
	/** What follows the language on the fence line. */
	info: string;
	indent: string;
	/** The whole block as written. */
	raw: string;
	/** The message up to the block. */
	before: () => string;
}

/** Replace closed `viz` fences. Fences inside other fences are text, and an open one is still arriving. */
export function replaceBlocks(markdown: string, draw: (block: Block) => string): string {
	const lines = markdown.split("\n");
	const output: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const open = FENCE.exec(lines[i]!);
		// A backtick fence cannot have backticks after it: that is inline code.
		if (!open || (open[2]!.startsWith("`") && open[3]!.includes("`"))) { output.push(lines[i]!); continue; }
		const [, indent, fence, info] = open;
		let end = i + 1;
		while (end < lines.length && !closes(lines[end]!, fence!)) end++;
		const block = lines.slice(i, end + 1);
		const language = LANGUAGE.exec(info!.trim());
		if (language && end < lines.length) {
			const body = lines.slice(i + 1, end).map((line) => line.startsWith(indent!) ? line.slice(indent!.length) : line);
			// The drawing is a paragraph of its own.
			if (output.length && output.at(-1)!.trim()) output.push("");
			const start = i;
			output.push(draw({ source: body.join("\n"), info: language[1]!, indent: indent!, raw: block.join("\n"), before: () => lines.slice(0, start).join("\n") }));
			if (lines[end + 1]?.trim()) output.push("");
		} else output.push(...block);
		i = end;
	}
	return output.join("\n");
}

function closes(line: string, fence: string): boolean {
	const text = line.trim();
	return text.length >= fence.length && text === fence[0]!.repeat(text.length) && /^ {0,3}\S/.test(line);
}

function draw(source: string, info: string, indent: string, raw: string, style: ChartStyle, margin: string): string {
	try {
		return rowsAsMarkdown(renderChart(parseChart(source, info), style).map((row) => isImageRow(row) ? margin + row : row), indent);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return `${cleanText(raw)}\n\n${rowsAsMarkdown([style.paint("muted", `Not drawn: ${reason}`)], indent)}`;
	}
}

/** Inline code keeps spaces and box characters; hard breaks keep one row per line. */
function rowsAsMarkdown(rows: readonly string[], indent: string): string {
	return rows.map((row) => {
		// A code span with spaces at both ends loses one at each.
		const text = row.replaceAll("`", "'").trimEnd();
		return `${indent}\`${/\S/.test(text) ? text : "\u00a0"}\``;
	}).join("  \n");
}

/** What this terminal and theme can show now, and a key that changes when any of it does. */
function terminalStyle(options: VizOptions, assistant: boolean): { key: string; native: boolean; margin: string; build: (width: number, topLevel: boolean) => ChartStyle } {
	const theme = options.theme();
	const glyphs = terminalGlyphs(process.env, process.platform);
	const caps = getCapabilities();
	const { showImages, outputPad } = options.settings();
	const raster = options.raster();
	const plain = !theme || glyphs === "ascii";
	const escape = (color: ThemeColor): string => plain ? "" : theme.getFgAnsi(color);
	const series = plain ? [] : [...new Map(SERIES.map((color) => [escape(color), color])).values()].slice(0, 8);
	const axis = escape("borderMuted");
	const colors = series.map((color) => rgb(escape(color)));
	const native = assistant && raster && showImages && caps.images && !plain && colors.every((color) => color !== undefined)
		&& useNativeImagePreview(caps.images, process.env.TERM_PROGRAM, configuredHerdrProtocol(options.configuredProtocol) ?? process.env.PI_IMAGE_PROTOCOL);
	const cell = getCellDimensions();
	const protocol = native ? caps.images : undefined;

	const paint = (role: ChartRole, text: string): string => {
		if (!text || plain) return text;
		if (role === "title") return theme.fg("text", theme.bold(text));
		return theme.fg(typeof role === "number" ? series[role % series.length]! : role === "axis" ? "borderMuted" : role, text);
	};
	const heat = (level: number, diverging: boolean, text: string): string => {
		const color = blend(diverging ? DIVERGING : SEQUENTIAL, level);
		const depth = caps.trueColor ? "truecolor" : "256";
		return `${ansi(color, true, depth)}${ansi(luminance(color) > 130 ? [20, 20, 20] : [245, 245, 245], false, depth)}${text}\x1b[0m`;
	};
	return {
		key: [assistant, glyphs, protocol, protocol && `${cell.widthPx}x${cell.heightPx}`, outputPad, caps.trueColor, axis, escape("text"), escape("muted"), ...series.map(escape)].join(),
		native: protocol !== undefined,
		// Pi pads text rows but writes image rows as they are.
		margin: " ".repeat(outputPad),
		build: (width, topLevel) => ({
			width, glyphs, paint,
			...(plain ? {} : { colors: series.length }),
			// Background colors would cut through the background of a user message or summary.
			...(plain || !assistant ? {} : { heat }),
			...(protocol && raster && topLevel ? {
				plot: (columns, rows, grid) => raster(columns, rows, grid, {
					cell, colors: colors as Rgb[], grid: rgb(axis) ?? [128, 128, 128],
					place: (png, across) => placeRow(png, across, protocol, cell),
				}),
			} : {}),
		}),
	};
}

/** One terminal row of an image. Its size in cells is exact whatever the terminal rounds. */
function placeRow(png: string, columns: number, protocol: "kitty" | "iterm2", cell: { widthPx: number; heightPx: number }): string {
	if (protocol === "iterm2") return encodeITerm2(png, { width: columns, height: 1, preserveAspectRatio: false });
	// Through renderImage, Pi also registers the image and can move it later without sending it again.
	return renderImage(png, { widthPx: columns * cell.widthPx, heightPx: cell.heightPx },
		{ maxWidthCells: columns, maxHeightCells: 1, imageId: allocateImageId(), moveCursor: false })?.sequence ?? "";
}

function rgb(escape: string): Rgb | undefined {
	const match = /38;2;(\d+);(\d+);(\d+)/.exec(escape);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function blend(palette: readonly Rgb[], level: number): Rgb {
	const position = Math.max(0, Math.min(1, level)) * (palette.length - 1), index = Math.min(palette.length - 2, Math.floor(position));
	const from = palette[index]!, to = palette[index + 1]!, part = position - index;
	const mix = (channel: 0 | 1 | 2): number => Math.round(from[channel] + (to[channel] - from[channel]) * part);
	return [mix(0), mix(1), mix(2)];
}
