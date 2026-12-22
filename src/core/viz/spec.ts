/**
 * Reads a `viz` block: `<kind> <title>`, then CSV with a header row; the first column is x or the
 * label. Lenient about notation that models mix (Markdown tables, tabs, `;`, currency), strict about
 * meaning: a block that could draw wrong numbers is refused with a reason.
 */
import { compileFormula, constant, type Formula } from "./formula.ts";
import { drawable, linearFit } from "./scale.ts";

export type ChartKind = "line" | "scatter" | "bar" | "hist" | "box" | "heat" | "array" | "bits";

export interface AxisRange { min?: number; max?: number; log: boolean }
export interface ChartRow {
	label: string;
	/** Position on a numeric x axis, or milliseconds from the first date. */
	x?: number;
	values: Array<number | undefined>;
	/** The values as written. */
	texts: string[];
}
export interface ChartSpec {
	kind: ChartKind;
	title: string;
	/** Name of the first column. */
	axis: string;
	series: string[];
	rows: ChartRow[];
	/** How rows are placed along x. */
	placement: "number" | "date" | "order";
	formulas: Array<{ name: string; at: Formula }>;
	x: AxisRange;
	y: AxisRange;
	/** Named positions in an array, and the range ruled out. */
	marks: Array<{ name: string; at: number }>;
	dim?: [number, number];
}

export const MAX_SERIES = 8;
const MAX_SOURCE = 64 * 1024;
/** Settings are short; longer lines are data, whatever they look like. */
const MAX_SETTING = 600;
const MAX_CELLS = 256;
const MAX_ARRAYS = 16;
const MAX_BITS = 512;
const KINDS: Readonly<Record<string, ChartKind>> = {
	line: "line", lines: "line", plot: "line", function: "line", area: "line", scatter: "scatter", points: "scatter",
	bar: "bar", bars: "bar", column: "bar", columns: "bar", hist: "hist", histogram: "hist", box: "box", boxplot: "box",
	heat: "heat", heatmap: "heat", matrix: "heat", array: "array", bits: "bits", bitfield: "bits",
};
/** Control, zero-width and bidirectional characters could move the cursor or reorder a row. */
const UNSAFE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[\d;?]*[ -/]*[@-~]|[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** Text that is safe to print. */
export const cleanText = (text: string): string => text.replace(/\r\n?/g, "\n").replace(UNSAFE, "");

export function parseChart(source: string, info = ""): ChartSpec {
	if (source.length > MAX_SOURCE) throw new Error("too much data for one chart");
	const spaced = cleanText(source).replaceAll("`", "'").replace(/ {2,}/g, " ").split("\n").filter((line) => line.trim());
	// In a table with tabs, one at either end of a line is an empty cell.
	const lines = spaced.some((line) => line.trim().includes("\t")) ? spaced.map((line) => line.replace(/^ | $/g, "")) : spaced.map((line) => line.trim());
	const { kind, title } = readHead(lines, cleanText(info).replaceAll("`", "'").trim());

	const chart: ChartSpec = { kind, title, axis: "", series: [], rows: [], placement: "order", formulas: [], x: { log: false }, y: { log: false }, marks: [] };
	let fit = false;
	const data = lines.filter((line) => {
		if (kind === "scatter" && /^(?:fit|trend)(?:\s*[:=]\s*(?:linear|true))?$/i.test(line)) return !(fit = true);
		return !readSetting(chart, line);
	});
	if (kind === "array") readArrays(chart, data);
	const table = kind === "array" ? [] : readTable(data, kind);
	if (kind === "hist") readNumbers(chart, table);
	else if (kind === "box") readGroups(chart, table);
	else if (kind === "bits") readBits(chart, table);
	else if (kind !== "array") readColumns(chart, table);
	check(chart, fit);
	if (fit) addFit(chart);
	return chart;
}

/** `bar Title`, `bar: Title`, `Bar chart: Title`, or `type:` and `title:` lines. Removes what it reads. */
function readHead(lines: string[], info: string): { kind: ChartKind; title: string } {
	let word: string | undefined, title: string | undefined;
	const head = info || lines[0] || "";
	if (!/^(?:type|title)\s*:/i.test(head)) {
		const match = /^([A-Za-z]+)(?:\s+(?:chart|plot|graph))?\s*:?\s*(.*)$/.exec(head);
		word = match?.[1] ?? head;
		title = match?.[2] || undefined;
		if (!info) lines.shift();
	}
	// Only what is still unknown, and only before the data: `Title: missing, 12` may be a row.
	for (let match; (match = /^(type|title)\s*:\s*(.*\p{L}.*)$/iu.exec(lines[0] ?? "")); lines.shift()) {
		if (match[1]!.toLowerCase() === "type" ? word !== undefined : title !== undefined) break;
		if (match[1]!.toLowerCase() === "type") word = match[2]!;
		else if (hasValues(lines[0]!) && hasValues(lines[1] ?? "")) throw new Error(`“${lines[0]!.slice(0, 40)}” could be a title or a row; put the title on the first line`);
		else title = match[2]!;
	}
	word ??= "";
	const kind = Object.hasOwn(KINDS, word.toLowerCase()) ? KINDS[word.toLowerCase()] : undefined;
	if (!kind) throw new Error(`“${word.slice(0, 40)}” is not a chart; use line, scatter, bar, hist, box, heat, array or bits`);
	return { kind, title: title ?? "" };
}

/** `missing, 12`: something after a separator is a number. */
const hasValues = (line: string): boolean => splitRow(line, findSeparator(line) ?? ",").slice(1).some((cell) => cell !== "" && !isText(cell));

/** An axis range (`x = 0..2pi`, `y = 1..100 log`) or, for line and scatter, a formula (`y = sin(x)`). */
function readSetting(chart: ChartSpec, line: string): boolean {
	if (chart.kind === "array" || chart.kind === "bits" || line.length > MAX_SETTING) return false;
	const setting = /^([xy])\s*[=:]\s*(.*)$/i.exec(line);
	if (setting && !/[,|;\t]/.test(setting[2]!)) {
		const log = /(?:^|\s)log$/i.test(setting[2]!);
		const text = (log ? setting[2]!.slice(0, -3) : setting[2]!).trim();
		const ends = text.replace(/^\[|\]$/g, "").split(/\.{2,}|…|\s+to\s+/i);
		if (ends.length === 2 || (log && !text)) {
			const axis = setting[1]!.toLowerCase() === "x" ? chart.x : chart.y;
			if (text) {
				axis.min = constant(ends[0]!);
				axis.max = constant(ends[1]!);
				if (axis.min >= axis.max) throw new Error(`the ${setting[1]} range must go from low to high`);
			}
			axis.log = log;
			return true;
		}
	}
	if (chart.kind !== "line" && chart.kind !== "scatter") return false;
	const formula = /^([^=,|;\t]+?)\s*=\s*([^=]+)$/.exec(line);
	// `threads=1, 120` is a row; the comma of `max(2x, 0)` is inside parentheses, and the bars of `| x |` come in pairs.
	if (!formula || /[,;\t]/.test(withoutParentheses(formula[2]!)) || formula[2]!.split("|").length % 2 === 0) return false;
	const call = /^(.+?)\s*\(\s*([A-Za-z])\s*\)$/.exec(formula[1]!);
	chart.formulas.push({ name: /^(?:y|f)$/i.test(call?.[1] ?? formula[1]!) ? line : formula[1]!, at: compileFormula(formula[2]!, call?.[2] ?? "x") });
	return true;
}

function withoutParentheses(text: string): string {
	let outside = "", depth = 0;
	for (const char of text) {
		if (char === "(") depth++;
		else if (char === ")") depth = Math.max(0, depth - 1);
		else if (depth === 0) outside += char;
	}
	return outside;
}

/** Quoted text replaced by as many `_`, so positions stay the same. */
const maskQuotes = (line: string): string => line.replace(/"[^"]*"/g, (quoted) => "_".repeat(quoted.length));

/** What separates the columns, from the first row. A `|` inside `x, |x|` is part of a name. */
function findSeparator(first: string): string | undefined {
	if (first.startsWith("|")) return "|";
	const masked = maskQuotes(first);
	return ["\t", ";", ",", "|"].find((candidate) => masked.includes(candidate));
}

/** The first row decides the separator and the number of columns; the other rows are read to match. */
function readTable(lines: string[], kind: ChartKind): string[][] {
	const first = lines[0] ?? "", separator = findSeparator(first);
	const rows = lines.filter((line) => !(/^[|\s:+-]+$/.test(line) && /--|:-|-:/.test(line)));
	if (kind === "hist") return readList(rows);
	const plain = separator === undefined || separator === ",";
	// `Milan 48,896` in the first row: nothing shows yet whether the comma separates.
	const word = first.lastIndexOf(" ", first.indexOf(","));
	if (separator === "," && !readColon(first) && word > 0 && isOneNumber(first.slice(word + 1))) throw new Error(COMMA);
	// A currency or percent sign on one side of a comma only: `€12,50`, `$5,937`, `45,134%`.
	if (plain && kind === "box" && rows.some((line) => SPLIT_AMOUNT.test(maskQuotes(withoutLabel(line))))) throw new Error(COMMA);
	const columns = separator === "," && !readColon(first) ? splitRow(first, ",").length : 0;
	const colons = columns ? readColonRows(rows.slice(1), columns) : false;
	let table = rows.map((line) => !plain ? splitRow(separator === "|" ? line.replace(/^\||\|$/g, "") : line, separator)
		: columns ? splitUnderHeader(line, columns, kind, colons) : splitAlone(line, kind));
	// Rows are filled up to the widest one: a few long rows and many short ones must not multiply.
	let width = table.reduce((most, row) => Math.max(most, row.length), 0);
	if (table.length * width > MAX_SOURCE) throw new Error("too much data for one chart");
	// A comma at the end of every line is not a column.
	while (width > 2 && table.every((row) => !row[width - 1])) width--;
	table = table.map((row) => row.slice(0, width));
	return plain ? table : readDecimalCommas(table);
}

const COMMA = "a comma inside a number looks like a new column; write 1200 or 12.5";
const WORDS = "a label and several numbers without commas; separate the columns with commas";

const SPLIT_AMOUNT = /[$€£¥]\s?\d[\d.]*,\d|\d,\d+(?:\.\d+)?\s?[%$€£¥]/;

/** `Jan: 12` or `Jan: 12, 15` as label and values; `undefined` when no value follows the colon. */
function readColon(line: string): { label: string; rest: string } | undefined {
	const masked = maskQuotes(line), comma = masked.indexOf(","), colon = masked.indexOf(": ");
	if (colon <= 0 || (comma >= 0 && comma < colon)) return undefined;
	const rest = line.slice(colon + 2).trim();
	return /^[-+−$€£¥\s]*\.?\d/.test(rest) ? { label: line.slice(0, colon).trim(), rest } : undefined;
}

/** Whether the rows below a header are written `Jan: 12, 15`: all of them, none that fits as `Step: 1, 95`, and no label twice. */
function readColonRows(rows: string[], columns: number): boolean {
	const colons = rows.flatMap((line) => readColon(line) ?? []);
	if (!colons.length || colons.length < rows.length || rows.some((line) => splitRow(line, ",").length === columns)) return false;
	if (new Set(colons.map(({ label }) => label)).size < colons.length) throw new Error(`“${colons[0]!.label.slice(0, 40)}: …” could be read in two ways; separate the label with a comma`);
	return true;
}

/** A row below a header with commas. */
function splitUnderHeader(line: string, columns: number, kind: ChartKind, colons: boolean): string[] {
	const cells = splitRow(line, ","), colon = readColon(line);
	if (colon && (kind === "box" || (kind === "bits" && cells.length > 1) || (cells.length === columns && isOneNumber(colon.rest) && colon.rest.includes(",")))) {
		// `Step: 1, 5, 6` and `Milan: 48,896`: the number after the colon is part of the label, or a value.
		throw new Error(`“${line.slice(0, 40)}” could be read in two ways; separate the label with a comma and write 1200 or 12.5`);
	}
	// `Jan: 100,200` below two value columns.
	if (colon && colons && columns > 2 && isOneNumber(colon.rest) && colon.rest.includes(",")) throw new Error(COMMA);
	// A bit field needs a width, so `fraction: 23` cannot be a label alone.
	if (colon && (colons || (kind === "bits" && cells.length === 1))) return [colon.label, ...(isText(colon.rest) ? splitCommas(colon.rest) : [colon.rest])];
	if (cells.length > 1) return splitCommas(line);
	// A label alone is a gap, but `Jan 12` may be a value in the wrong place.
	if (/\s/.test(line) && endsInNumber(line)) throw new Error(WORDS);
	return cells;
}

/** A row where no header shows the columns: `Jan: 12, 15`, `Jan, 12`, `Jan 12` or `Jan:12`. */
function splitAlone(line: string, kind: ChartKind): string[] {
	const colon = readColon(line);
	if (colon) {
		// `Jan: 1,200` is one value, but a group of a box plot has several, so there it could be two.
		if (kind === "bits" && colon.rest.includes(",")) throw new Error(`“${line.slice(0, 40)}” could be read in two ways; separate the label with a comma`);
		if (colon.rest.includes(",") && isOneNumber(colon.rest) && (kind === "box" || isText(colon.rest))) throw new Error(COMMA);
		return [colon.label, ...(isText(colon.rest) ? splitCommas(colon.rest) : [colon.rest])];
	}
	const words = line.split(/\s+/);
	if (words.length > 1) return splitWords(words);
	const cut = TIME.test(line) ? -1 : line.indexOf(":");
	return cut < 0 ? [line] : [line.slice(0, cut), line.slice(cut + 1)];
}

/** The last word is the value, with what belongs to it: `Milan 980 €`, `Milan €1 234`. */
function splitWords(words: string[]): string[] {
	let at = words.length - 1;
	if (at > 1 && /^[%$€£¥]$/.test(words[at]!)) at--;
	let start = at;
	while (start > 1 && /^\d{3}(?:\.\d+)?[%kKMB]?$/.test(words[start]!) && /^[-+−$€£¥]*\d{1,3}$/.test(words[start - 1]!)) start--;
	// Only a sign shows where a number with spaces starts.
	if (/^[-+−$€£¥]/.test(words[start]!)) at = start;
	// `Room 1 200`, `Milan 1 234` and `Milan 12 15 11` look the same: is the first number a name or a value?
	const before = words[at - 1]!.replace(/[,;]$/, "");
	if (at > 1 && (!isText(before) || /^[%$€£¥]$/.test(before))) throw new Error(WORDS);
	return [words.slice(0, at).join(" ").replace(/\s*:$/, ""), words.slice(at).join(" ").replace(/^:/, "")];
}

/** A label whose last word is a number: `Room 1`, but perhaps also `Milan €1` cut out of `Milan €1,200`. */
const endsInNumber = (label: string): boolean => !isText(label.trim().replace(/\s[%$€£¥]$/, "").split(/\s+/).at(-1));

/** `Q1,5%,6%` without its first cell, unless a number could start there. */
function withoutLabel(line: string): string {
	const comma = maskQuotes(line).indexOf(",");
	return comma > 0 && !endsInNumber(line.slice(0, comma)) ? line.slice(comma + 1) : line;
}

function splitCommas(line: string): string[] {
	// `Milan, 1,200, 980`: one comma separates, the other belongs to a number. In `Q1,5, 6` the digit is the label's.
	if (/,\s/.test(maskQuotes(line)) && /\d,\d/.test(maskQuotes(withoutLabel(line)))) throw new Error(COMMA);
	return splitRow(line, ",");
}

/** A number without its sign, currency, percent or scale. */
const bare = (text: string): string => text.length > 40 ? text : text.replace(/^[-+−$€£¥\s]+|[%$€£¥kKMB\s]+$/g, "");
/** `980`, `12.5`, `1,200.50`, `12,5` or `1.200,50`: text that a reader could take for one number. */
const isOneNumber = (text: string): boolean => /^(?:\d+(?:[.,]\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3})+,\d+)$/.test(bare(text));
const isDecimalComma = (text: string): boolean => /^(?:0,\d+|\d+,(?:\d{1,2}|\d{4,}))$/.test(bare(text));

/** Where commas do not separate columns, `14,5` and `0,125` are decimals and `1,200` is a thousand. */
function readDecimalCommas(table: string[][]): string[][] {
	const cells = table.flat();
	if (!cells.some(isDecimalComma)) return table;
	// Next to a decimal comma, `1.200` and `1,200` could be a thousand or a fraction.
	if (cells.some((text) => !isDecimalComma(text) && /^\d{1,3}(?:[.,]\d{3})+$/.test(bare(text)))) throw new Error("numbers mix decimal commas and thousands; use a dot for decimals and no thousands mark");
	return table.map((row) => row.map((text) => isDecimalComma(text) ? text.replace(",", ".") : text));
}

/** A list may use any separator, but a comma inside a number must not split it in two. */
function readList(lines: string[]): string[][] {
	const rows = lines.map((line) => line.replace(/^\||[|,;]$/g, "").trim());
	const numbers = rows.filter((row) => /\d/.test(row));
	// Written with spaces, up to a few groups are one number: `1 234`, `€120 500`.
	const isGroup = (text: string): boolean => /^\d{1,3}(?: \d{3}){1,3}(?:\.\d+)?$/.test(bare(text));
	// `12,5`, `1,200` or `1 200` on each line is a number, not two.
	const perLine = numbers.length > 1 && numbers.some((row) => /\d[, ]\d/.test(row)) && numbers.every((row) => isOneNumber(row) || isGroup(row));
	const columns = rows.some((row) => !/\d/.test(row) && /[,;|\t]/.test(row));
	// Beside commas a space can only be inside a number; without them, a sign or a short first group shows it.
	const amounts = numbers.some((row) => /[$€£¥]\s?\d{1,3} \d{3}(?!\d)|(?<!\d)\d{1,3} \d{3}\s?[%$€£¥]/.test(row));
	const spaces = amounts || (numbers.some((row) => /[,;|\t]/.test(row))
		? numbers.some((row) => row.split(/[,;|\t]/).some((cell) => isGroup(cell.trim())))
		: numbers.some((row) => isGroup(row) && (bare(row) !== row || (numbers.length > 1 && /^\d{1,2} /.test(row)))));
	if (perLine || columns || spaces || numbers.some((row) => SPLIT_AMOUNT.test(row) || (/\d,\d/.test(row) && /[\s;|]/.test(row)))) {
		throw new Error("hist needs one list of numbers, with commas only between them; use bar for counts");
	}
	return rows.map((row) => row.split(/[\s,;|]+/).filter(Boolean));
}

function splitRow(line: string, separator: string): string[] {
	const cells: string[] = [];
	let text = "", open = false;
	for (let i = 0; i <= line.length; i++) {
		const char = line[i];
		if (char === undefined || (char === separator && !open)) {
			cells.push(text.trim());
			text = "";
		} else if (char === '"' && open && line[i + 1] === '"') { text += '"'; i++; }
		else if (char === '"' && (open || !text.trim())) open = !open;
		else text += char;
	}
	return cells;
}

const MISSING = /^(?:|-|–|—|\?|n\/?a|nan|null|none)$/i;
const SCALE: Readonly<Record<string, number>> = { "": 1, k: 1e3, K: 1e3, M: 1e6, B: 1e9 };

/** A number, `undefined` for a gap, or NaN for text. Currency, % and an attached k, M or B are understood; units are not. */
function readNumber(text: string): number | undefined {
	if (MISSING.test(text)) return undefined;
	const plain = text.replace("−", "-").replace(/^([-+]?)\s*[$€£¥]\s*/, "$1").replace(/\s*[%$€£¥]$/, "").replace(/^([-+]?[1-9]\d{0,2})((?:[,_ ]\d{3})+)(?=\D|$)/, (_, head: string, tail: string) => head + tail.replace(/\D/g, ""));
	const match = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)([kKMB]?)$/.exec(plain);
	const value = match ? Number(match[1]) * SCALE[match[2]!]! : NaN;
	if (!Number.isNaN(value) && !drawable(value)) throw new Error(`“${text.slice(0, 40)}” is too large or too small to draw`);
	return value;
}

const isText = (cell: string | undefined): boolean => cell !== undefined && Number.isNaN(readNumber(cell));

/** Taking a data row for the header would drop its values, so an unclear first row is refused. */
function hasHeader(table: string[][], kind: ChartKind): boolean {
	const [first, ...rest] = table;
	if (!first || !rest.length) return false;
	const names = first.slice(1);
	if (names.some(isText) || first[0] === "") return true;
	if (!isText(first[0])) return false;
	// `n, 1, 2` over rows with a numeric x.
	if ((kind === "line" || kind === "scatter") && rest.every((row) => !isText(row[0]))) return true;
	// `month, NA`: a region or a missing value?
	if (names.length && names.every((name) => MISSING.test(name)) && names.some((name) => /[a-z]/i.test(name))) throw new Error(UNCLEAR);
	const own = naming(names);
	if (own === "values" && names.length < 2) return false;
	// `month, 2025, 2026` or `hour, 0, 1, 2, 3` over values that do not count. Any other numbers here
	// are names nobody can confirm, or the values of columns without names.
	if (own === "names" && !rest.every((row) => naming(row.slice(1)) === "names")) return true;
	throw new Error(UNCLEAR);
}

const UNCLEAR = "the first row could be names or values; name the columns with words";
type Naming = "names" | "values" | "unclear";
const isYear = (value: number): boolean => Number.isInteger(value) && value >= 1900 && value < 2100;

/** Whether numbers look like column names: years, a regular count, or just a rising row. */
function naming(cells: string[]): Naming {
	const numbers = cells.map((cell) => /^\d+$/.test(cell) ? Number(cell) : NaN);
	if (!numbers.length || numbers.some(Number.isNaN)) return "values";
	if (numbers.every(isYear) && new Set(numbers).size === numbers.length) return numbers.length > 1 ? "names" : "unclear";
	if (numbers.length < 2 || !numbers.every((value, i) => i === 0 || value > numbers[i - 1]!)) return "values";
	return numbers.length > 3 && numbers.every((value, i) => i === 0 || value - numbers[i - 1]! === numbers[1]! - numbers[0]!) ? "names" : "unclear";
}

function readColumns(chart: ChartSpec, table: string[][]): void {
	// Formulas under a header alone: there is nothing to plot from the table.
	if (chart.formulas.length && table.length === 1 && table[0]!.every(isText)) table = [];
	const header = hasHeader(table, chart.kind) ? table.shift()! : undefined;
	const width = header?.length ?? Math.max(0, ...table.map((row) => row.length));
	chart.axis = header?.[0] ?? "";
	chart.series = Array.from({ length: Math.max(0, width - 1) }, (_, i) => header?.[i + 1] ?? "");
	chart.rows = table.map((row) => {
		const label = row[0]!;
		if (row.length > width) throw new Error(`“${label.slice(0, 40)}” has ${row.length} values, expected ${width}`);
		if (row.length < width && /\s/.test(label) && endsInNumber(label)) throw new Error(`“${label.slice(0, 40)}” has ${row.length - 1} value${row.length === 2 ? "" : "s"}, expected ${width - 1}; separate the label with a comma`);
		const cells = Array.from({ length: width - 1 }, (_, i) => row[i + 1] ?? "");
		return { label, values: cells.map(requireNumber), texts: cells };
	});
	// Without names nobody could tell several columns apart, nor the labels of a bare matrix from its values.
	if ((chart.series.length > 1 || chart.kind === "heat") && chart.series.some((name) => !name)) throw new Error("name the columns in a first row");
	if (chart.kind !== "line" && chart.kind !== "scatter") return;
	const numbers = chart.rows.map((row) => readNumber(row.label));
	if (numbers.every((x) => x !== undefined && !Number.isNaN(x))) place(chart, "number", numbers as number[]);
	else if (chart.rows.every((row) => DATE.test(row.label))) place(chart, "date", readDates(chart.rows.map((row) => row.label)));
	else if (chart.rows.every((row) => TIME.test(row.label))) place(chart, "date", readTimes(chart.rows.map((row) => row.label)));
}

const TIME = /^(\d{1,2}):(\d\d)(?::(\d\d(?:\.\d+)?))?$/;

/** Times without a date. An earlier one after a later one is the next day; twice, and the days are a guess. */
function readTimes(texts: string[]): number[] {
	let days = 0, last = 0;
	return texts.map((text) => {
		const [, hours, minutes, seconds = "0"] = TIME.exec(text)!;
		if (Number(hours) > 24 || Number(minutes) > 59 || Number(seconds) >= 60) throw new Error(`“${text}” is not a time`);
		const time = ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
		if (time < last && ++days > 1) throw new Error("the times go back more than once; add the date");
		last = time;
		return days * 86_400_000 + time;
	});
}

const DATE = /^(\d{4}-\d\d(?:-\d\d)?)(?:[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)\s?(?:(Z)|([+-]\d\d):?(\d\d))?)?$/;

/** Milliseconds from the earliest of the dates: absolute ones have no room for nanoseconds. Without a zone a time is UTC. */
function readDates(texts: string[]): number[] {
	const dates = texts.map((text) => {
		const [, day, time, , hours, minutes] = DATE.exec(text)!;
		const value = Date.parse(time ? `${day}T${time}${hours ? `${hours}:${minutes}` : "Z"}` : day!);
		// 30 February would silently become 2 March.
		if (Number.isNaN(value) || !new Date(Date.parse(day!)).toISOString().startsWith(day!)) throw new Error(`“${text}” is not a date`);
		// `Date.parse` stops at milliseconds.
		return { value, rest: Number(`0.${/\.\d{3}(\d+)/.exec(time ?? "")?.[1] ?? 0}`) };
	});
	const origin = dates.reduce((least, { value }) => Math.min(least, value), Infinity);
	return dates.map(({ value, rest }) => value - origin + rest);
}

function place(chart: ChartSpec, placement: "number" | "date", positions: number[]): void {
	chart.placement = placement;
	chart.rows.forEach((row, i) => { row.x = positions[i]!; });
	if (chart.kind === "line") chart.rows.sort((a, b) => a.x! - b.x!);
}

function requireNumber(text: string): number | undefined {
	const value = readNumber(text);
	if (Number.isNaN(value)) throw new Error(`“${text.slice(0, 40)}” is not a number`);
	// What a comma leaves of `1,000` or `2,021`.
	if (/^0\d/.test(text)) throw new Error(`“${text.slice(0, 40)}” could be part of a larger number; write 1200 or 12.5`);
	return value;
}

function readNumbers(chart: ChartSpec, table: string[][]): void {
	const cells = table.flat();
	const names: string[] = [];
	while (cells.length && isText(cells[0]) && !/\d/.test(cells[0]!)) names.push(cells.shift()!);
	chart.axis = names.join(" ");
	const values = cells.map((cell) => {
		if (isText(cell)) throw new Error(`hist needs raw numbers, not “${cell.slice(0, 40)}”; use bar for counts`);
		return requireNumber(cell);
	}).filter((value) => value !== undefined);
	if (values.length) chart.rows = [{ label: "", values, texts: [] }];
}

/** One group per row, one value per row (`group, value`), or one group per column. */
function readGroups(chart: ChartSpec, table: string[][]): void {
	const [first, ...rest] = table;
	if (first && rest.length && naming(isText(first[0]) && first.length === 2 ? first.slice(1) : first) !== "values") throw new Error(UNCLEAR);
	if (first?.every(isText) && rest.length) {
		const perRow = /^groups?$/i.test(first[0]!) || rest.some((row) => isText(row[0]));
		if (!perRow) {
			if (rest.some((row) => row.length !== first.length)) throw new Error(`every row needs ${first.length} values, one per group`);
			// `gruppo, valore` over 1, 1, 2: numbered groups, one per row, look just like a column of values.
			const ids = rest.map((row) => readNumber(row[0]!));
			if (first.length > 1 && (ids[0] === 0 || ids[0] === 1 || isYear(ids[0]!)) && ids.every((id, i) => i === 0 || id === ids[i - 1] || id === ids[i - 1]! + 1)) {
				throw new Error("the first column could be group numbers or values; start group names with a letter");
			}
			chart.rows = first.map((label, i) => ({ label, values: rest.map((row) => requireNumber(row[i]!)).filter((value) => value !== undefined), texts: [] }));
			return;
		}
		table = rest;
	}
	const groups = new Map<string, number[]>();
	for (const [label, ...cells] of table) {
		const values = groups.get(label!) ?? [];
		for (const cell of cells.map(requireNumber)) if (cell !== undefined) values.push(cell);
		groups.set(label!, values);
	}
	chart.rows = [...groups].map(([label, values]) => ({ label, values, texts: [] }));
}

/** `2, 5, 8` or `name: 2, 5, 8` is a row; `lo: 0, hi: 6` names positions; `dim: 0..3` rules them out. */
function readArrays(chart: ChartSpec, lines: string[]): void {
	for (const line of lines) {
		const range = /^dim\s*[:=]\s*(\d+)(?:\s*\.\.\s*(\d+))?$/i.exec(line);
		if (range) {
			chart.dim = [Number(range[1]), Number(range[2] ?? range[1])];
			continue;
		}
		const marks = line.length > MAX_SETTING ? [] : line.replace(/\s?([:=])\s?/g, "$1").split(/[\s,]+/).filter(Boolean).map((part) => /^([^:=]+)[:=](-?\d+)$/.exec(part));
		if (marks.length && marks.every((mark) => mark !== null)) {
			chart.marks.push(...marks.map((mark) => ({ name: mark[1]!, at: Number(mark[2]) })));
			continue;
		}
		const row = /^(?:([^,:|\[\]]+?)\s*:\s*)?\[?(.*?)\]?$/.exec(line)!;
		const list = row[2]!.trim(), separator = [",", "|", ";", "\t"].find((candidate) => list.includes(candidate));
		const texts = separator ? splitRow(separator === "|" ? list.replace(/^\||\|$/g, "") : list, separator) : list.split(/\s+/);
		chart.rows.push({ label: row[1] ?? "", values: [], texts });
	}
	if (chart.rows.length > MAX_ARRAYS) throw new Error(`more than ${MAX_ARRAYS} rows`);
	const size = Math.max(0, ...chart.rows.map((row) => row.texts.length));
	if (size > MAX_CELLS) throw new Error(`more than ${MAX_CELLS} cells`);
	const outside = [...chart.marks.map((mark) => mark.at), ...(chart.dim ?? [])].find((at) => at < 0 || at >= size);
	if (chart.rows.length && outside !== undefined) throw new Error(`index ${outside} is outside the array`);
}

/** `name, bits` or `name, bits, value`, in the order they are laid out. */
function readBits(chart: ChartSpec, table: string[][]): void {
	// `1 bit` or a row with a value is a field written wrong, not a header.
	const header = table.length > 1 && isText(table[0]![1]) && !/\d/.test(table[0]![1]!) && !table[0]!.slice(2).some((cell) => /^\d/.test(cell)) ? table.shift()! : [];
	// `bit_offset` and `bitOffset` are two words.
	const words = header.map((name) => name.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2"));
	const position = /\b(?:offset|start|pos\w*|from|range|index|inizio|msb|lsb|hi|high|lo|low|end|stop|first|last)\b/i;
	if (table.some((row) => row.length > 3) || position.test(words[1] ?? "") || position.test(words[2] ?? "") || /^val/i.test(words[1] ?? "")) {
		throw new Error("bits needs name, width, value in this order; the positions are computed");
	}
	chart.rows = table.map(([label, bits, value]) => {
		const width = readNumber(bits ?? "");
		if (width === undefined || !Number.isInteger(width) || width < 1) throw new Error(`“${label!.slice(0, 40)}” needs a whole number of bits`);
		return { label: label!, values: [width], texts: [value ?? ""] };
	});
	if (chart.rows.reduce((sum, row) => sum + row.values[0]!, 0) > MAX_BITS) throw new Error(`more than ${MAX_BITS} bits`);
}

function addFit(chart: ChartSpec): void {
	const points = chart.rows.flatMap((row) => row.values[0] === undefined ? [] : [[row.x!, row.values[0]] as const]);
	const line = linearFit(points);
	if (!line) throw new Error("fit needs at least two different x values");
	const { slope, intercept } = line, ys = points.map(([, y]) => y);
	const allowed = (ys.reduce((a, b) => Math.max(a, b)) - ys.reduce((a, b) => Math.min(a, b))) / 100;
	// Far from x = 0, as with years, a rounded slope or intercept would describe another line.
	let digits = 3, a = 0, b = 0;
	do {
		a = Number(slope.toPrecision(digits));
		b = Number(intercept.toPrecision(digits));
	} while (digits++ < 16 && points.some(([x]) => Math.abs(a * x + b - (slope * x + intercept)) > allowed));
	chart.formulas.push({ name: `fit: y = ${a}x ${b < 0 ? "-" : "+"} ${Math.abs(b)}`, at: (x) => slope * x + intercept });
}

function check(chart: ChartSpec, fit: boolean): void {
	if (chart.kind === "array" && chart.rows.length) return;
	const values = chart.rows.flatMap((row) => row.values).filter((value) => value !== undefined);
	if (!values.length && !chart.formulas.length) throw new Error("no data to draw");
	if (chart.kind !== "heat" && chart.series.length + chart.formulas.length + Number(fit) > MAX_SERIES) throw new Error(`more than ${MAX_SERIES} series; draw several charts`);
	if (chart.rows.length && chart.placement !== "number") {
		if (chart.kind === "scatter") throw new Error("scatter needs a numeric x column");
		if (chart.formulas.length || chart.x.log || chart.x.min !== undefined) throw new Error("a formula or an x range needs a numeric x column");
	}
	if (!chart.x.log && !chart.y.log) return;
	if (chart.kind !== "line" && chart.kind !== "scatter") throw new Error("log axes work with line and scatter");
	const positions = chart.rows.map((row) => row.x ?? 1);
	if ((chart.y.log && (values.some((value) => value <= 0) || (chart.y.min ?? 1) <= 0)) || (chart.x.log && (positions.some((x) => x <= 0) || (chart.x.min ?? 1) <= 0))) {
		throw new Error("a log axis needs positive values");
	}
}
