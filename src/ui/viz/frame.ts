/** Text helpers shared by every chart: fitting labels, the axis frame, the legend. */
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { TerminalGlyphs } from "../../core/terminal-glyphs.ts";
import { ASCII_MARKS, type Paint, type PlotFactory } from "./plot.ts";

export interface ChartStyle {
	/** Terminal columns available. */
	width: number;
	glyphs: TerminalGlyphs;
	paint: Paint;
	/** How many series the theme can tell apart by color. */
	colors?: number;
	/** Draw `text` on a heat color, `level` 0 to 1. Absent without color. */
	heat?: (level: number, diverging: boolean, text: string) => string;
	/** Native graphics for line and scatter. Absent: draw with characters. */
	plot?: PlotFactory;
}

/** Exactly `columns` wide. */
export function fit(text: string, columns: number, align: "left" | "right" | "center" = "left"): string {
	if (columns <= 0) return "";
	const short = visibleWidth(text) <= columns ? text : columns === 1 ? truncateToWidth(text, 1, "").replace(/\x1b\[0?m/g, "") : `${truncateToWidth(text, columns - 1, "").replace(/\x1b\[0?m/g, "")}…`;
	const space = Math.max(0, columns - visibleWidth(short));
	const before = align === "right" ? space : align === "center" ? Math.floor(space / 2) : 0;
	return " ".repeat(before) + short + " ".repeat(space - before);
}

/** Notes on as many rows as they need. */
export function joinNotes(notes: readonly string[], width: number): string[] {
	const rows: string[] = [];
	for (const note of notes) {
		const joined = rows.length ? `${rows.at(-1)} · ${note}` : note;
		if (rows.length && visibleWidth(joined) <= width) rows[rows.length - 1] = joined;
		else rows.push(fit(note, Math.min(width, visibleWidth(note))));
	}
	return rows;
}

export interface AxisLabel { at: number; text: string }

/** The labels that fit on one row without touching, centred on their column. */
export function placeLabels(labels: readonly AxisLabel[], columns: number): AxisLabel[] {
	const placed: AxisLabel[] = [];
	let free = 0;
	for (const { at, text } of labels) {
		const width = visibleWidth(text);
		const start = Math.max(0, Math.min(columns - width, Math.round(at - (width - 1) / 2)));
		if (width > columns || start < free) continue;
		placed.push({ at: start, text });
		free = start + width + 2;
	}
	return placed;
}

/** Plot rows between a labelled left axis and a labelled bottom axis. */
export function frame(plot: readonly string[], columns: number, left: ReadonlyMap<number, string>, bottom: readonly AxisLabel[], style: ChartStyle): string[] {
	const { paint, glyphs } = style;
	const [side, tick, corner, floor, mark] = glyphs === "ascii" ? "|++-+" : "│┤└─┬";
	const gutter = Math.max(0, ...[...left.values()].map((text) => visibleWidth(text)));
	const rows = plot.map((row, i) => paint("muted", (left.get(i) ?? "").padStart(gutter)) + paint("axis", ` ${left.has(i) ? tick : side}`) + row);

	const placed = placeLabels(bottom, columns);
	const shown = new Set(placed.map((label) => label.text));
	const marks = new Set(bottom.filter((label) => shown.has(label.text)).map((label) => Math.round(label.at)));
	const line = Array.from({ length: columns }, (_, column) => marks.has(column) ? mark : floor).join("");
	rows.push(paint("muted", (left.get(plot.length) ?? "").padStart(gutter)) + paint("axis", ` ${corner}${line}`));
	let labels = "";
	for (const { at, text } of placed) labels += " ".repeat(Math.max(0, at - visibleWidth(labels))) + text;
	if (labels) rows.push(" ".repeat(gutter + 2) + paint("muted", labels));
	return rows;
}

/** Title and legend share the first row when both fit. */
export function heading(title: string, names: readonly string[], mark: string | ((series: number) => string), style: ChartStyle): string[] {
	const { paint, width, glyphs } = style;
	const rows: string[] = title ? [paint("title", visibleWidth(title) > width ? fit(title, width) : title)] : [];
	if (!names.some(Boolean)) return rows;
	if (style.colors !== undefined && names.length > style.colors) throw new Error(`this theme has colors for ${style.colors} series; draw several charts`);
	let used = title && visibleWidth(title) < width - 4 ? visibleWidth(title) + 3 : 0;
	if (used) rows[0] += "   ";
	else rows.push("");
	names.forEach((name, i) => {
		const symbol = glyphs === "ascii" ? ASCII_MARKS[i % ASCII_MARKS.length]! : typeof mark === "string" ? mark : mark(i);
		const label = fit(name, Math.min(visibleWidth(name), width - 2, 32));
		const size = visibleWidth(label) + 2;
		if (used + size > width) { rows.push(""); used = 0; }
		rows[rows.length - 1] += `${paint(i, symbol)} ${paint("text", label)}  `;
		used += size + 2;
	});
	return rows.map((row) => row.trimEnd());
}
