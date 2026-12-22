/** Axis scales and the statistics charts compute, so a model does not have to. Pure. */
export interface Tick { value: number; text: string }
export interface Scale {
	/** Position of a value along the axis, 0 to 1 inside it. */
	at(value: number): number;
	/** Value at a position. */
	from(position: number): number;
	ticks: Tick[];
}

/** Sizes a chart accepts. Squares, sums and spans of these never overflow, so nothing below has to guard for it. */
export const drawable = (value: number): boolean => value === 0 || (Math.abs(value) >= 1e-100 && Math.abs(value) <= 1e100);

/** Round tick step: 1, 2 or 5 times a power of ten. */
function niceStep(span: number, count: number): number {
	const raw = span / Math.max(1, count);
	const power = 10 ** Math.floor(Math.log10(raw));
	const step = [1, 2, 5, 10].find((multiple) => raw <= multiple * power * (1 + 1e-9)) ?? 10;
	return step * power;
}

const SUFFIXES = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "k"]] as const;

/** A short label that still tells neighbouring ticks apart. `largest` gives a whole axis one unit. */
export function formatNumber(value: number, step: number, largest = Math.abs(value)): string {
	const size = Math.max(largest, step);
	if (size === 0) return "0";
	if (size >= 1e15 || size < 1e-4) {
		if (value === 0) return "0";
		const digits = Math.floor(Math.log10(Math.abs(value)) + 1e-9) - Math.floor(Math.log10(step) + 1e-9);
		return value.toExponential(Math.min(15, Math.max(0, digits))).replace("e+", "e");
	}
	const decimals = (unit: number): number => Math.max(0, -Math.floor(Math.log10(step / unit) + 1e-9));
	const scaled = SUFFIXES.find(([limit]) => size >= limit * (limit === 1e3 ? 10 : 1)) ?? (step >= 1e3 ? [1e3, "k"] as const : undefined);
	// Next to a large offset a unit would need more digits than it saves.
	const [unit, suffix] = scaled && decimals(scaled[0]) <= 2 ? scaled : [1, ""];
	const text = (value / unit).toFixed(Math.min(20, decimals(unit)));
	return value === 0 && suffix ? "0" : `${Number(text) === 0 ? text.replace("-", "") : text}${suffix}`;
}

/** A single value to four significant digits, or more where values that differ by `spread` need them. */
export function brief(value: number, spread = Math.abs(value)): string {
	let digits = 4;
	while (digits < 15 && Math.abs(Number(value.toPrecision(digits)) - value) > spread / 1000) digits++;
	return String(Number(value.toPrecision(digits)));
}

/** Too close for a double to hold round ticks between them. */
export const same = (low: number, high: number, precision = 1e-13): boolean => high - low <= Math.max(Math.abs(low), Math.abs(high)) * precision;

/** `exact` keeps the ends as given; otherwise they move out to the nearest ticks. */
export function makeScale(low: number, high: number, count: number, options: { log?: boolean; exact?: boolean } = {}): Scale {
	if (options.log) return logScale(low, high, options.exact === true);
	if (same(low, high)) {
		const margin = Math.abs(low) / 2 || 1;
		low -= margin;
		high += margin;
		options = { exact: true };
	}
	// With fewer than three intervals a round step can miss the range.
	const step = niceStep(high - low, Math.max(3, count));
	const start = options.exact ? Math.ceil(low / step - 1e-9) : Math.floor(low / step + 1e-9);
	const end = options.exact ? Math.floor(high / step + 1e-9) : Math.ceil(high / step - 1e-9);
	if (!options.exact) {
		low = start * step;
		high = end * step;
	}
	const ticks: Tick[] = [];
	for (let i = start; i <= end; i++) {
		const value = Math.max(low, Math.min(high, i * step));
		ticks.push({ value, text: formatNumber(i === 0 ? 0 : value, step, Math.max(Math.abs(low), Math.abs(high))) });
	}
	return { ticks, at: (value) => (value - low) / (high - low), from: (position) => low + position * (high - low) };
}

function logScale(low: number, high: number, exact: boolean): Scale {
	let start = Math.log10(low), end = Math.log10(high);
	const narrow = same(low, high, 1e-12);
	if (!exact && !narrow) { start = Math.floor(start + 1e-9); end = Math.ceil(end - 1e-9); }
	if (narrow || start === end) { start -= 0.5; end += 0.5; }
	const stride = Math.max(1, Math.ceil((end - start) / 8));
	const multiples = end - start < 2 ? [1, 2, 5] : [1];
	const ticks: Tick[] = [];
	for (let power = Math.floor(start); power <= Math.ceil(end); power += stride) {
		for (const multiple of multiples) {
			const value = multiple * 10 ** power, position = Math.log10(value);
			if (position >= start - 1e-9 && position <= end + 1e-9) ticks.push({ value, text: formatNumber(value, value) });
		}
	}
	// Less than a decade can fall between 1, 2 and 5.
	if (ticks.length < 2) ticks.splice(0, 2, ...makeScale(low, high, 4, { exact: true }).ticks);
	return { ticks, at: (value) => (Math.log10(value) - start) / (end - start), from: (position) => 10 ** (start + position * (end - start)) };
}

const ascending = (values: readonly number[]): number[] => [...values].sort((a, b) => a - b);

/** Linear interpolation between order statistics, the default of R, NumPy and spreadsheets. */
export function quantile(sorted: readonly number[], p: number): number {
	const position = (sorted.length - 1) * p, index = Math.floor(position);
	const lower = sorted[index]!, upper = sorted[index + 1] ?? lower;
	return lower + (upper - lower) * (position - index);
}

const varies = (values: readonly number[]): boolean => values.some((value) => value !== values[0]);

export interface Summary { n: number; mean: number; median: number; sd: number }
/** `sd` is the sample standard deviation. */
export function summary(values: readonly number[]): Summary {
	const n = values.length;
	// Rounding would give equal values a mean beside them and a tiny deviation.
	if (!varies(values)) return { n, mean: values[0]!, median: values[0]!, sd: 0 };
	const mean = values.reduce((sum, value) => sum + value / n, 0);
	const variance = n > 1 ? values.reduce((sum, value) => sum + (value - mean) ** 2 / (n - 1), 0) : 0;
	return { n, mean, median: quantile(ascending(values), 0.5), sd: Math.sqrt(variance) };
}

/** What a few operations on numbers of this size can be off by. */
const rounding = (...values: number[]): number => 8 * Number.EPSILON * Math.max(...values.map(Math.abs));

export interface BoxStats { low: number; q1: number; median: number; q3: number; high: number; outliers: number[]; n: number }
/** Tukey's box plot: whiskers end at the last value within 1.5 times the box, the rest are outliers. */
export function boxStats(values: readonly number[]): BoxStats {
	const sorted = ascending(values);
	const q1 = quantile(sorted, 0.25), q3 = quantile(sorted, 0.75);
	// A value exactly 1.5 boxes away is inside, whatever rounding makes of it.
	const reach = 1.5 * (q3 - q1) + rounding(q1, q3);
	const isInside = (value: number): boolean => value >= q1 - reach && value <= q3 + reach;
	const inside = sorted.filter(isInside);
	return { low: inside[0]!, q1, median: quantile(sorted, 0.5), q3, high: inside.at(-1)!, outliers: sorted.filter((value) => !isInside(value)), n: sorted.length };
}

/** Equal bins with round edges, sized by Freedman–Diaconis with Sturges as a fallback. */
export function bins(values: readonly number[], most: number): { start: number; step: number; counts: number[] } {
	const sorted = ascending(values);
	const low = sorted[0]!, high = sorted.at(-1)!;
	if (same(low, high)) {
		const step = Number.isInteger(low) && Math.abs(low) < 1e15 ? 1 : 10 ** Math.floor(Math.log10(Math.abs(low)));
		return { start: low - step / 2, step, counts: [sorted.length] };
	}
	const spread = quantile(sorted, 0.75) - quantile(sorted, 0.25);
	const sturges = Math.ceil(Math.log2(sorted.length)) + 1;
	const wanted = spread > 0 ? (high - low) / (2 * spread / Math.cbrt(sorted.length)) : sturges;
	const limit = Math.max(1, most - 1);
	const step = niceStep(high - low, Math.max(1, Math.min(limit, Math.max(wanted, sturges))));
	const slack = rounding(low, high) / step;
	const start = Math.floor(low / step + slack) * step;
	const counts = Array<number>(Math.max(1, Math.min(most, Math.ceil((high - start) / step - slack)))).fill(0);
	// The last bin includes its upper edge.
	for (const value of sorted) counts[Math.min(counts.length - 1, Math.max(0, Math.floor((value - start) / step + slack)))]!++;
	return { start, step, counts };
}

/** Pearson correlation, `undefined` when a side does not vary. */
export function correlation(points: ReadonlyArray<readonly [number, number]>): number | undefined {
	const xs = summary(points.map(([x]) => x)), ys = summary(points.map(([, y]) => y));
	if (points.length < 3 || !(xs.sd > 0) || !(ys.sd > 0)) return undefined;
	return points.reduce((sum, [x, y]) => sum + (x - xs.mean) / xs.sd * ((y - ys.mean) / ys.sd), 0) / (points.length - 1);
}

/** Least-squares line, `undefined` when x does not vary. */
export function linearFit(points: ReadonlyArray<readonly [number, number]>): { slope: number; intercept: number } | undefined {
	const n = points.length;
	if (!varies(points.map(([x]) => x))) return undefined;
	if (!varies(points.map(([, y]) => y))) return { slope: 0, intercept: points[0]![1] };
	const meanX = points.reduce((sum, [x]) => sum + x / n, 0), meanY = points.reduce((sum, [, y]) => sum + y / n, 0);
	const spread = points.reduce((sum, [x]) => sum + (x - meanX) ** 2, 0);
	const slope = points.reduce((sum, [x, y]) => sum + (x - meanX) * (y - meanY), 0) / spread;
	return { slope, intercept: meanY - slope * meanX };
}
