/** Draws a parsed chart as terminal rows. Every row fits `style.width`. */
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ChartKind, ChartSpec } from "../../core/viz/spec.ts";
import { drawBars, drawBoxes, drawHeat, drawHistogram } from "./bars.ts";
import { drawArray, drawBits } from "./cells.ts";
import type { ChartStyle } from "./frame.ts";
import { drawXY } from "./xy.ts";

export type { ChartStyle } from "./frame.ts";

const MIN_WIDTH = 30;
const MAX_WIDTH = 84;

/** Equally wide stand-ins for marks that a console font or an ASCII terminal lacks. */
const STAND_INS: Readonly<Record<ChartStyle["glyphs"], Readonly<Record<string, string>>>> = {
	full: {},
	basic: { "━": "─", "┃": "│", "●": "■", "○": "o" },
	ascii: { "–": "-", "−": "-", "·": ".", "…": "~" },
};

const DRAW: Readonly<Record<ChartKind, (spec: ChartSpec, style: ChartStyle) => string[]>> = {
	line: drawXY, scatter: drawXY, bar: drawBars, hist: drawHistogram, box: drawBoxes, heat: drawHeat, array: drawArray, bits: drawBits,
};

/** Rows that carry native graphics are measured by the host, not by their text. */
export const isImageRow = (row: string): boolean => /\x1b_G|\x1b\]1337;/.test(row);

export function renderChart(spec: ChartSpec, style: ChartStyle): string[] {
	if (style.width < MIN_WIDTH) throw new Error(`needs ${MIN_WIDTH} columns, ${style.width} available`);
	const width = Math.min(style.width, MAX_WIDTH);
	let rows = DRAW[spec.kind](spec, { ...style, width });
	const standIns = STAND_INS[style.glyphs];
	rows = rows.map((row) => row.replace(/[━┃●○–−·…]/g, (mark) => standIns[mark] ?? mark));
	// Pi stops on a row wider than the terminal, so never hand one over.
	if (rows.some((row) => !isImageRow(row) && visibleWidth(row) > style.width)) throw new Error("does not fit this terminal");
	return rows;
}
