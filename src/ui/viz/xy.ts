/** Line and scatter charts, from data, formulas or both. */
import { correlation, drawable, formatNumber, makeScale, quantile, same, type Scale } from "../../core/viz/scale.ts";
import type { ChartSpec } from "../../core/viz/spec.ts";
import { visibleWidth } from "@earendil-works/pi-tui";
import { frame, heading, joinNotes, type AxisLabel, type ChartStyle } from "./frame.ts";
import { createCellPlot, type Plot } from "./plot.ts";

type Point = readonly [x: number, y: number] | undefined;
interface Trace {
	name: string;
	points: Point[];
	dots: boolean;
	/** The formula behind the points. */
	at?: (x: number) => number;
}

/** A column of characters gets 4 checked samples of a formula, and 16 drawn ones between them: a narrow pulse stays visible. */
const CHECKED = 4, FINE = 16;

export function drawXY(spec: ChartSpec, style: ChartStyle): string[] {
	const ordered = spec.placement === "order";
	const xOf = (row: ChartSpec["rows"][number], i: number): number => ordered ? i : row.x!;
	const positions = spec.rows.map(xOf);
	const [left, right] = [spec.x.min ?? least(positions) ?? (spec.x.log ? 0.1 : -10), spec.x.max ?? most(positions) ?? (spec.x.log ? 100 : 10)];
	// Points at the ends of the axis keep half a cell of margin, so only a single position needs widening.
	const x = makeScale(left, right, Math.max(2, Math.floor(style.width / 9)), { log: spec.x.log, exact: true });

	const traces: Trace[] = spec.series.map((name, column) => ({
		name, dots: spec.kind === "scatter",
		points: spec.rows.map((row, i) => row.values[column] === undefined ? undefined : [xOf(row, i), row.values[column]] as const),
	}));
	const samples = style.width * CHECKED * FINE;
	for (const { name, at } of spec.formulas) {
		const sample = (part: number): Point => {
			const position = x.from(part), result = at(position), value = Math.abs(result) < 1e-100 ? 0 : result;
			return drawable(value) && (!spec.y.log || value > 0) ? [position, value] : undefined;
		};
		const points = Array.from({ length: samples + 1 }, (_, i) => sample(i / samples));
		if (isTooFast(points.filter((_, i) => i % FINE === 0), sample, spec.y.log)) throw new Error(`“${name.slice(0, 40)}” changes too fast for this chart; narrow the x range`);
		const values = points.flatMap((point) => point ? [point[1]] : []), first = values[0];
		// The rounding noise of a constant, as in sin(x)^2 + cos(x)^2.
		const flat = first !== undefined && same(least(values)!, most(values)!, 1e-12);
		traces.push({ name, dots: false, at, points: flat ? points.map((point) => point && [point[0], first]) : points });
	}

	const { range, cut } = verticalRange(spec, traces, x);
	const y = makeScale(range[0], range[1], 5, { log: spec.y.log, exact: spec.y.min !== undefined });
	// Equal steps get a whole number of rows, so every tick is exactly on a row.
	const target = Math.max(8, Math.min(12, Math.round(style.width / 7)));
	const intervals = y.ticks.length - 1;
	const even = intervals > 0 && y.ticks.every((tick, i) => Math.abs(y.at(tick.value) - i / intervals) < 1e-6);
	const height = even ? intervals * Math.max(1, Math.round(target / intervals)) + 1 : target;
	const rowOf = (value: number): number => height - 0.5 - y.at(value) * (height - 1);
	const labels = new Map(y.ticks.map((tick) => [Math.floor(rowOf(tick.value)), tick.text]));

	const columns = style.width - Math.max(...[...labels.values()].map((text) => visibleWidth(text))) - 2;
	const columnOf = (value: number): number => 0.5 + x.at(value) * (columns - 1);
	const plot = style.plot?.(columns, height, [...labels.keys()]) ?? createCellPlot(columns, height, [...labels.keys()], style.glyphs, style.paint);
	// Points go over formulas, so a fitted line never hides the data.
	let visible = false;
	for (const series of [...traces.keys()].sort((a, b) => Number(traces[a]!.dots) - Number(traces[b]!.dots))) visible = draw(plot, traces[series]!, series, columnOf, rowOf, columns, height) || visible;
	if (!visible) throw new Error("nothing to draw in this range");
	const hidden = plot.hidden().map((series) => `${traces[series]!.name || "a series"} is hidden behind another series`);

	const names = traces.length > 1 || (spec.title && traces[0]?.name !== spec.title) ? traces.map((trace) => trace.name) : [];
	const title = spec.title || (traces.length === 1 ? traces[0]!.name : "");
	return [
		...heading(title, title === names[0] && names.length === 1 ? [] : names, (series) => traces[series]!.dots ? "●" : "━", style),
		...frame(plot.rows(), columns, labels, bottomLabels(spec, x, positions, columnOf), style),
		...footer(spec, traces, [...hidden, ...(cut ? ["a curve goes on beyond the y axis"] : [])], style),
	];
}

/** Samples of a fast wave can form a slow one that does not exist. Uneven points in between show it. */
function isTooFast(points: readonly Point[], sample: (part: number) => Point, log: boolean): boolean {
	const to = log ? Math.log10 : Number, steps = points.length - 1;
	const seen: number[] = [], misses: number[] = [];
	for (let i = 0; i < steps; i++) {
		const share = (i * 0.618034) % 1, from = points[i], end = points[i + 1], between = sample((i + share) / steps);
		if (!from || !end || !between) continue;
		const a = to(from[1]), b = to(end[1]), value = to(between[1]);
		seen.push(a, value);
		misses.push(Math.abs(value - a - (b - a) * share));
	}
	seen.sort((a, b) => a - b);
	if (!seen.length) return false;
	const height = quantile(seen, 0.95) - quantile(seen, 0.05);
	// The noise of a constant is no wave. A few misses are jumps and poles.
	return height > 1e-9 * Math.max(Math.abs(seen[0]!), Math.abs(seen.at(-1)!)) && misses.filter((miss) => miss > height / 4).length > misses.length / 10;
}

const least = (values: readonly number[]): number | undefined => values.length ? values.reduce((a, b) => Math.min(a, b)) : undefined;
const most = (values: readonly number[]): number | undefined => values.length ? values.reduce((a, b) => Math.max(a, b)) : undefined;

function verticalRange(spec: ChartSpec, traces: readonly Trace[], x: Scale): { range: [number, number]; cut: boolean } {
	if (spec.y.min !== undefined && spec.y.max !== undefined) return { range: [spec.y.min, spec.y.max], cut: false };
	let cut = false;
	const inside = (trace: Trace): number[] => valuesInside(trace, x, spec.y.log);
	const values = traces.slice(0, spec.series.length).flatMap(inside);
	for (const trace of traces.slice(spec.series.length)) {
		const sorted = inside(trace).sort((a, b) => a - b);
		if (!sorted.length) continue;
		// Near a pole a few huge samples would flatten the whole curve: show its bulk instead.
		const bulk = [quantile(sorted, 0.05), quantile(sorted, 0.95)] as const, far = 4 * (bulk[1] - bulk[0]);
		for (const [i, end] of [sorted[0]!, sorted.at(-1)!].entries()) {
			const wild = !spec.y.log && Math.abs(end - bulk[i]!) > far && !isPeak(trace.points, end, quantile(sorted, 0.5));
			cut ||= wild;
			values.push(wild ? bulk[i]! : end);
		}
	}
	const low = least(values), high = most(values);
	if (low === undefined || high === undefined) throw new Error("nothing to draw in this range");
	return { range: [low, high], cut };
}

/** The values between the ends of the x axis, with those where a line crosses the ends. */
function valuesInside(trace: Trace, x: Scale, log: boolean): number[] {
	const values: number[] = [];
	// Lines are straight on the plot, so a crossing on a log axis is found in the logarithm.
	const [to, back] = log ? [Math.log10, (value: number) => 10 ** value] : [Number, Number];
	trace.points.forEach((point, i) => {
		if (!point) return;
		const at = x.at(point[0]), last = trace.dots ? undefined : trace.points[i - 1];
		if (at >= 0 && at <= 1) values.push(point[1]);
		if (!last) return;
		const from = x.at(last[0]);
		for (const end of [0, 1]) if ((from - end) * (at - end) < 0) values.push(back(to(last[1]) + (to(point[1]) - to(last[1])) * (end - from) / (at - from)));
	});
	return values;
}

/** A smooth summit or valley, unlike a pole, has samples of similar height on both sides. */
function isPeak(points: readonly Point[], value: number, middle: number): boolean {
	const at = points.findIndex((point) => point?.[1] === value);
	return [points[at - 1], points[at + 1]].every((point) => point && (point[1] - middle) / (value - middle) >= 0.5);
}

/** True when some of the trace is inside the plot. */
function draw(plot: Plot, trace: Trace, series: number, columnOf: (x: number) => number, rowOf: (y: number) => number, columns: number, rows: number): boolean {
	let visible = false;
	let previous: [number, number] | undefined;
	trace.points.forEach((point, i) => {
		const current: [number, number] | undefined = point && [columnOf(point[0]), rowOf(point[1])];
		const last = previous;
		previous = current;
		if (!point || !current) return;
		if (trace.dots || (!last && !trace.points[i + 1])) {
			if (clip(current, current, columns, rows)) { plot.dot(...current, series); visible = true; }
			return;
		}
		const join = (from: readonly [number, number], to: readonly [number, number]): void => {
			const segment = clip(from, to, columns, rows);
			if (segment) { plot.line(...segment, series); visible = true; }
		};
		// A formula may be undefined exactly at a pole: look across a single missing sample too.
		const before = trace.points[i - 1] ?? (trace.at && trace.points[i - 2]);
		if (!before) return;
		const start = [columnOf(before[0]), rowOf(before[1])] as const;
		const pole = trace.at && (!last || Math.abs(start[1] - current[1]) > 1) ? findPole(trace.at, before, point) : undefined;
		if (pole && Math.abs(rowOf(pole[0][1]) - rowOf(pole[1][1])) > rows) {
			// Each branch goes on to the edge, and nothing joins them.
			join(start, [columnOf(pole[0][0]), rowOf(pole[0][1])]);
			join([columnOf(pole[1][0]), rowOf(pole[1][1])], current);
		} else if (last) join(last, current);
	});
	return visible;
}

/** Closes in on a jump. It shrinks on a steep line and stays at a step; at a pole it grows, and the last points beside it are returned. */
function findPole(at: (x: number) => number, from: readonly [number, number], to: readonly [number, number]): [readonly [number, number], readonly [number, number]] | undefined {
	const jump = Math.abs(to[1] - from[1]);
	for (let i = 0; i < 40; i++) {
		// Off the middle, where a pole at a round number would give no value.
		const x = from[0] + (to[0] - from[0]) * 0.45, y = at(x);
		if (!Number.isFinite(y) || x <= from[0] || x >= to[0]) break;
		if (Math.abs(y - from[1]) > Math.abs(to[1] - y)) to = [x, y];
		else from = [x, y];
	}
	return Math.abs(to[1] - from[1]) > 4 * jump ? [from, to] : undefined;
}

/** Liang–Barsky: the part of a segment between the ends of both axes, which lie half a cell inside the plot. */
function clip([x0, y0]: readonly [number, number], [x1, y1]: readonly [number, number], columns: number, rows: number): [number, number, number, number] | undefined {
	const dx = x1 - x0, dy = y1 - y0, edge = 0.5 - 1e-6;
	let from = 0, to = 1;
	for (const [direction, distance] of [[-dx, x0 - edge], [dx, columns - edge - x0], [-dy, y0 - edge], [dy, rows - edge - y0]] as const) {
		if (direction === 0) { if (distance < 0) return undefined; continue; }
		const at = distance / direction;
		if (direction < 0) from = Math.max(from, at); else to = Math.min(to, at);
	}
	return from <= to ? [x0 + from * dx, y0 + from * dy, x0 + to * dx, y0 + to * dy] : undefined;
}

function bottomLabels(spec: ChartSpec, x: Scale, positions: readonly number[], columnOf: (x: number) => number): AxisLabel[] {
	if (spec.placement === "number" || !spec.rows.length) {
		// Between the years 2024 and 2026 there is no 2024.5.
		const isWhole = (value: number): boolean => Math.abs(value - Math.round(value)) < 1e-6;
		const whole = positions.length && positions.every(Number.isInteger) && !spec.x.log ? x.ticks.filter((tick) => isWhole(tick.value)) : [];
		if (whole.length > 1 && whole.length < x.ticks.length) return whole.map((tick) => ({ at: columnOf(tick.value) - 0.5, text: formatNumber(Math.round(tick.value), 1) }));
		return x.ticks.map((tick) => ({ at: columnOf(tick.value) - 0.5, text: tick.text }));
	}
	const all = spec.rows.map((row, i) => ({ at: columnOf(positions[i]!) - 0.5, text: row.label }));
	// Equal steps read better than as many labels as possible.
	const widest = Math.max(...all.map((label) => visibleWidth(label.text)));
	const span = all.at(-1)!.at - all[0]!.at;
	const stride = Math.max(1, Math.ceil((widest + 2) * (all.length - 1) / Math.max(1, span)));
	return all.filter((_, i) => i % stride === 0);
}

function footer(spec: ChartSpec, traces: readonly Trace[], more: readonly string[], style: ChartStyle): string[] {
	const notes: string[] = [];
	if (spec.axis && !/^x$/i.test(spec.axis) && spec.placement === "number") notes.push(`x: ${spec.axis}`);
	if (spec.kind === "scatter" && spec.series.length === 1) {
		const points = traces[0]!.points.filter((point) => point !== undefined);
		const r = correlation(points);
		notes.push(`n = ${points.length}`);
		if (r !== undefined) notes.push(Math.abs(r) > 0.995 && Math.abs(r) < 1 - 1e-14 ? `|r| > 0.99${r < 0 ? ", falling" : ""}` : `r = ${Number(r.toFixed(2))}`);
	}
	return joinNotes([...notes, ...more], style.width).map((row) => style.paint("muted", row));
}
