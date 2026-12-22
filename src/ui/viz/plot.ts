/**
 * The plotting area of a chart. Charts draw on a `Plot` in cell units and never know whether it is made
 * of characters (here) or of native graphics (`image/plot-raster.ts`).
 */
import type { TerminalGlyphs } from "../../core/terminal-glyphs.ts";

/** What a piece of text is, or the index of the series it belongs to. */
export type ChartRole = "title" | "text" | "muted" | "axis" | number;
export type Paint = (role: ChartRole, text: string) => string;

/** Coordinates are cells from the top left corner; the middle of the first cell is (0.5, 0.5). */
export interface Plot {
	line(x0: number, y0: number, x1: number, y1: number, series: number): void;
	dot(x: number, y: number, series: number): void;
	/** Series that were drawn but lie completely under another one. */
	hidden(): number[];
	/** One string per row, each exactly as wide as the plot. */
	rows(): string[];
}
export type PlotFactory = (columns: number, rows: number, grid: readonly number[]) => Plot;

export const ASCII_MARKS = "*o+x#@%&";
const HALVES = " ▀▄█";
/** Bit of each Braille dot, by row and column. */
const BRAILLE = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]] as const;

/** `grid` lists the rows that carry a tick; the guide shows only where nothing is drawn. */
export function createCellPlot(columns: number, rows: number, grid: readonly number[], glyphs: TerminalGlyphs, paint: Paint): Plot {
	const [across, down] = glyphs === "full" ? [2, 4] : glyphs === "basic" ? [1, 2] : [1, 1];
	const dots = new Uint8Array(columns * rows);
	const owner = new Uint8Array(columns * rows);
	const set = (px: number, py: number, series: number): void => {
		if (px < 0 || py < 0 || px >= columns * across || py >= rows * down) return;
		const cell = Math.floor(py / down) * columns + Math.floor(px / across);
		dots[cell]! |= glyphs === "full" ? BRAILLE[py % 4]![px % 2]! : 1 << (py % down);
		owner[cell] = series;
		drawn.add(series);
	};
	const drawn = new Set<number>();
	const guide = glyphs === "full" ? "┈" : " ";
	return {
		hidden: () => [...drawn].filter((series) => !owner.some((other, cell) => other === series && dots[cell])),
		line(x0, y0, x1, y1, series) {
			const ax = x0 * across - 0.5, ay = y0 * down - 0.5, bx = x1 * across - 0.5, by = y1 * down - 0.5;
			const steps = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay))));
			for (let i = 0; i <= steps; i++) set(Math.round(ax + (bx - ax) * i / steps), Math.round(ay + (by - ay) * i / steps), series);
		},
		dot(x, y, series) {
			const px = Math.round(x * across - 0.5), py = Math.round(y * down - 0.5);
			set(px, py, series);
			// A single Braille dot is too faint for a point: use the 2×2 block around it.
			if (glyphs === "full") {
				const dx = x * across - 0.5 >= px ? 1 : -1, dy = y * down - 0.5 >= py ? 1 : -1;
				set(px + dx, py, series);
				set(px, py + dy, series);
				set(px + dx, py + dy, series);
			}
		},
		rows() {
			return Array.from({ length: rows }, (_, row) => {
				let line = "", run = "", role: ChartRole = "axis";
				for (let column = 0; column < columns; column++) {
					const mask = dots[row * columns + column]!, series = owner[row * columns + column]!;
					const next: ChartRole = mask ? series : "axis";
					const char = !mask ? (grid.includes(row) ? guide : " ")
						: glyphs === "full" ? String.fromCharCode(0x2800 + mask) : glyphs === "basic" ? HALVES[mask]! : ASCII_MARKS[series % ASCII_MARKS.length]!;
					if (next !== role && run) { line += paint(role, run); run = ""; }
					role = next;
					run += char;
				}
				return line + paint(role, run);
			});
		},
	};
}
