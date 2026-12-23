/** Charts made of labelled rows (bar, box, heat) and the histogram. They are cells on every terminal. */
import { visibleWidth } from "@earendil-works/pi-tui";
import { bins, boxStats, brief, formatNumber, makeScale, summary, type Scale } from "../../core/viz/scale.ts";
import type { ChartRow, ChartSpec } from "../../core/viz/spec.ts";
import { fit, frame, heading, joinNotes, placeLabels, type ChartStyle } from "./frame.ts";
import { ASCII_MARKS } from "./plot.ts";

const MAX_ROWS = 40;
const UPPER_EIGHTHS = " ▁▂▃▄▅▆▇█";

/** A chart longer than a screen stops being a picture. Say what was left out. */
function shorten(rows: readonly ChartRow[], limit: number, style: ChartStyle): { shown: readonly ChartRow[]; note: string[] } {
	const shown = rows.slice(0, limit), hidden = rows.length - shown.length;
	return { shown, note: hidden ? [style.paint("muted", `… ${hidden} more ${hidden === 1 ? "row" : "rows"}`)] : [] };
}

const widest = (texts: readonly string[]): number => texts.reduce((width, text) => Math.max(width, visibleWidth(text)), 0);

/** A bar of `length` cells growing right or left. Lower halves leave a gap between rows, so bars never merge. */
function bar(length: number, room: number, leftwards: boolean, glyphs: ChartStyle["glyphs"], ascii: string): string {
	const parts = glyphs === "full" ? 2 : 1;
	const units = Math.min(room * parts, Math.max(1, Math.round(length * parts)));
	const whole = (glyphs === "ascii" ? ascii : "▄").repeat(Math.floor(units / parts));
	if (units % parts === 0) return whole;
	return leftwards ? `▗${whole}` : `${whole}▖`;
}

export function drawBars(spec: ChartSpec, style: ChartStyle): string[] {
	const { paint, width } = style;
	const several = spec.series.length > 1;
	const { shown, note } = shorten(spec.rows, Math.max(1, Math.floor(MAX_ROWS / Math.max(1, spec.series.length))), style);
	const values = shown.flatMap((row) => row.values).filter((value) => value !== undefined);
	const low = Math.min(0, ...values), high = Math.max(0, ...values);
	const texts = Math.min(widest(shown.flatMap((row) => row.texts)), 16);
	// Long labels give way first: a bar without room would vanish.
	const labels = Math.min(widest(shown.map((row) => row.label)), Math.floor(width / 3), width - texts - 11);
	const room = width - labels - texts - 3;
	// Bars start on a cell edge, so the zero line is straight.
	const zero = low < 0 ? Math.min(room - (high > 0 ? 1 : 0), Math.max(1, Math.round(-low * room / (high - low)))) : 0;
	const perUnit = Math.min(high > 0 ? (room - zero) / high : Infinity, low < 0 ? zero / -low : Infinity);
	const rows = shown.flatMap((row) => row.values.map((value, series) => {
		const label = paint("text", fit(series ? "" : row.label, labels, "right"));
		const axis = paint("axis", style.glyphs === "ascii" ? "|" : "│");
		const text = paint("muted", fit(value === undefined ? "–" : row.texts[series]!, Math.min(texts, visibleWidth(row.texts[series]!) || 1)));
		const length = value ? Math.abs(value) * perUnit : 0;
		const ascii = several ? ASCII_MARKS[series % ASCII_MARKS.length]! : "#";
		const left = value !== undefined && value < 0 ? bar(length, zero, true, style.glyphs, ascii) : "";
		const right = value !== undefined && value > 0 ? bar(length, room - zero, false, style.glyphs, ascii) : "";
		return `${label} ${zero ? " ".repeat(zero - visibleWidth(left)) + paint(series, left) : ""}${axis}${right ? paint(series, right) : ""} ${text}`;
	}));
	const name = spec.series[0] ?? "";
	return [...heading(spec.title || (several ? "" : name), several ? spec.series : [], "■", style), ...rows, ...note];
}

export function drawHistogram(spec: ChartSpec, style: ChartStyle): string[] {
	const { paint, glyphs } = style;
	const values = spec.rows[0]!.values as number[];
	const { start, step, counts } = bins(values, Math.max(4, Math.min(30, Math.floor((style.width - 8) / 2))));
	const y = makeScale(0, Math.max(...counts), 4);
	const intervals = y.ticks.length - 1;
	const height = intervals * Math.max(1, Math.round(8 / intervals));
	// Counts are whole numbers.
	const ticks = y.ticks.filter((tick) => Number.isInteger(tick.value));
	const left = new Map(ticks.map((tick) => [height - Math.round(y.at(tick.value) * height), formatNumber(tick.value, 1)]));
	const room = style.width - widest([...left.values()]) - 3;
	const column = Math.max(1, Math.min(Math.max(6, Math.ceil(24 / counts.length)), Math.floor(room / counts.length)));
	const parts = glyphs === "full" ? 8 : glyphs === "basic" ? 2 : 1;
	const plot = Array.from({ length: height }, (_, row) => paint(0, counts.map((count) => {
		const units = Math.max(count ? 1 : 0, Math.round(y.at(count) * height * parts));
		const fill = Math.max(0, Math.min(parts, units - (height - 1 - row) * parts));
		const char = glyphs === "ascii" ? " #"[fill]! : UPPER_EIGHTHS[fill * (8 / parts)]!;
		// A gap keeps neighbouring bins apart.
		return char.repeat(Math.max(1, column - 1)) + (column > 1 ? " " : "");
	}).join("")));
	// A single bin is centred on its value, so its edges are not round.
	const edgeText = (value: number): string => counts.length === 1 ? brief(value, step) : formatNumber(value, step);
	const edges = Array.from({ length: counts.length + 1 }, (_, i) => ({ at: i * column, text: edgeText(Math.abs(start + i * step) < step / 1e6 ? 0 : start + i * step) }));
	const { n, mean, median, sd } = summary(values);
	return [
		...heading(spec.title || spec.axis, [], "", style),
		...frame(plot, counts.length * column + 1, left, edges, style),
		paint("muted", fit(`n ${n} · mean ${brief(mean, sd)} · median ${brief(median, sd)} · sd ${brief(sd)}`, style.width).trimEnd()),
	];
}

export function drawBoxes(spec: ChartSpec, style: ChartStyle): string[] {
	const { paint, width, glyphs } = style;
	const { shown, note } = shorten(spec.rows, 20, style);
	const groups = shown.map((row) => ({ label: row.label, stats: row.values.length ? boxStats(row.values as number[]) : undefined }));
	const drawn = groups.flatMap(({ stats }) => stats ?? []);
	if (!drawn.length) throw new Error("the first groups have no values");
	const labels = Math.min(widest(groups.map((group) => group.label)), Math.floor(width / 3));
	const room = width - labels - 2;
	const x = makeScale(Math.min(...drawn.map((stats) => Math.min(stats.low, ...stats.outliers))), Math.max(...drawn.map((stats) => Math.max(stats.high, ...stats.outliers))), Math.max(2, Math.floor(room / 12)));
	const column = (value: number): number => Math.round(x.at(value) * (room - 1));
	const [open, close, whisker, box, middle, outlier] = glyphs === "ascii" ? "||-=Mo" : "├┤─▒┃○";
	const covered: string[] = [];
	const rows = groups.map(({ label, stats }, series) => {
		if (!stats) return `${paint("text", fit(label, labels, "right"))}  ${paint("muted", "–")}`;
		const cells = Array.from({ length: room }, () => " ");
		const span = (from: number, to: number, char: string): void => { for (let i = column(from); i <= column(to); i++) cells[i] = char; };
		span(stats.low, stats.high, whisker!);
		span(stats.low, stats.low, open!);
		span(stats.high, stats.high, close!);
		span(stats.q1, stats.q3, box!);
		for (const value of stats.outliers) cells[column(value)] = outlier!;
		const at = column(stats.median), under = stats.outliers.filter((value) => column(value) === at).length;
		if (under) covered.push(`${label}: ${under} outlier${under > 1 ? "s" : ""} at the median`);
		return `${paint("text", fit(label, labels, "right"))}  ${paint(series % 8, cells.slice(0, at).join(""))}${paint("title", middle!)}${paint(series % 8, cells.slice(at + 1).join("").trimEnd())}`;
	});
	return [...heading(spec.title, [], "", style), ...rows, ...ruler(x, room, labels + 2, style), ...note, ...joinNotes(covered, width).map((row) => paint("muted", row))];
}

/** A bottom axis for rows that carry their own labels. */
function ruler(scale: Scale, columns: number, indent: number, style: ChartStyle): string[] {
	const placed = placeLabels(scale.ticks.map((tick) => ({ at: scale.at(tick.value) * (columns - 1), text: tick.text })), columns);
	let labels = "";
	for (const { at, text } of placed) labels += " ".repeat(Math.max(0, at - labels.length)) + text;
	return [" ".repeat(indent) + style.paint("muted", labels)];
}

export function drawHeat(spec: ChartSpec, style: ChartStyle): string[] {
	const { paint, width, glyphs } = style;
	const { shown, note } = shorten(spec.rows, MAX_ROWS, style);
	const values = shown.flatMap((row) => row.values).filter((value) => value !== undefined);
	if (!values.length) throw new Error("the first rows have no values");
	const low = Math.min(...values), high = Math.max(...values), limit = Math.max(-low, high);
	// Values on both sides of zero, such as correlations, need zero in the middle of the colors.
	const diverging = low < 0 && high > 0;
	const level = (value: number): number => diverging ? 0.5 + value / limit / 2 : high > low ? (value - low) / (high - low) : 0.5;
	const labels = Math.min(widest(shown.map((row) => row.label)), Math.floor(width / 3));
	const room = Math.floor((width - labels - 1) / Math.max(1, spec.series.length));
	const wanted = Math.min(14, Math.max(widest(spec.series), widest(shown.flatMap((row) => row.texts))) + 2);
	const numbers = widest(shown.flatMap((row) => row.texts)) < room;
	const size = Math.max(numbers ? 0 : 2, Math.min(room, wanted));
	if (size > room) throw new Error(`needs ${labels + 1 + spec.series.length * 2} columns, ${width} available`);
	const cell = (value: number | undefined, text: string, columns = size): string => {
		// The lowest ASCII shade is a space too.
		if (value === undefined) return fit(style.heat || numbers ? "" : "?", columns);
		const at = level(value);
		if (style.heat) return style.heat(at, diverging, fit(numbers ? text : "", columns, "center"));
		const shade = " .:-=+*#%@"[Math.min(9, Math.floor(at * 10))]!;
		return numbers ? fit(text, columns, "right") : fit(shade.repeat(Math.max(1, columns - 1)), columns);
	};
	const head = spec.series.some(Boolean) && `${" ".repeat(labels + 1)}${paint("muted", spec.series.map((name) => fit(name, size, glyphs === "ascii" && numbers ? "right" : "center")).join(""))}`.trimEnd();
	const rows = shown.map((row) => `${paint("text", fit(row.label, labels, "right"))} ${row.values.map((value, i) => cell(value, row.texts[i]!)).join("")}`);
	const [from, to] = diverging ? [-limit, limit] : [low, high];
	const end = ` ${brief(to, to - from)}`, left = `${brief(from, to - from)} `;
	const start = " ".repeat(Math.max(0, Math.min(labels + 1, width - left.length - end.length - 5))) + left;
	const swatch = Math.max(1, Math.min(size, Math.floor((width - start.length - end.length) / 5)));
	const scale = numbers ? [] : [paint("muted", start) + [0, 0.25, 0.5, 0.75, 1].map((at) => cell(from * (1 - at) + to * at, "", swatch)).join("") + paint("muted", end)];
	return [...heading(spec.title, [], "", style), ...(head ? [head] : []), ...rows, ...note, ...scale];
}
