/** Boxes in a row: arrays with indices and pointers, and bit layouts. */
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ChartRow, ChartSpec } from "../../core/viz/spec.ts";
import { fit, heading, joinNotes, type ChartStyle } from "./frame.ts";

type Borders = Record<"top" | "middle" | "bottom", readonly [left: string, join: string, right: string]> & { line: string; side: string };
const BOX: Borders = { top: ["┌", "┬", "┐"], middle: ["├", "┼", "┤"], bottom: ["└", "┴", "┘"], line: "─", side: "│" };
const ASCII: Borders = { top: ["+", "+", "+"], middle: ["+", "+", "+"], bottom: ["+", "+", "+"], line: "-", side: "|" };

const rule = (borders: Borders, at: "top" | "middle" | "bottom", widths: readonly number[]): string =>
	borders[at][0] + widths.map((width) => borders.line.repeat(width)).join(borders[at][1]) + borders[at][2];

const MAX_HEIGHT = 60;

/** Several rows share one index axis. A long array continues below. */
export function drawArray(spec: ChartSpec, style: ChartStyle): string[] {
	const { paint, width, glyphs } = style;
	const borders = glyphs === "ascii" ? ASCII : BOX;
	const length = Math.max(...spec.rows.map((row) => row.texts.length));
	const marks = new Map<number, string>();
	for (const { name, at } of spec.marks) marks.set(at, marks.has(at) ? `${marks.get(at)},${name}` : name);
	const arrow = glyphs === "ascii" ? "^" : "↑";
	const labels = Math.max(...spec.rows.map((row) => visibleWidth(row.label)));
	const indent = labels ? " ".repeat(Math.min(labels, Math.floor(width / 4)) + 1) : "";
	const content = Math.max(String(length - 1).length, ...spec.rows.flatMap((row) => row.texts.map((text) => visibleWidth(text))), ...[...marks.values()].map((name) => visibleWidth(name) + 1));
	const size = Math.min(content + 2, 24, width - indent.length - 2);
	const capacity = Math.max(1, Math.floor((width - indent.length - 1) / (size + 1)));
	const dimmed = (index: number): boolean => spec.dim !== undefined && index >= spec.dim[0] && index <= spec.dim[1];
	const series = [...marks.keys()].sort((a, b) => a - b);

	const chunks = Math.max(1, Math.floor(MAX_HEIGHT / (spec.rows.length * 2 + 3))), end = Math.min(length, chunks * capacity);
	const lines: string[] = [];
	for (let start = 0; start < end; start += capacity) {
		const indices = Array.from({ length: Math.min(capacity, end - start) }, (_, i) => start + i);
		const widths = indices.map(() => size);
		const spread = (cell: (index: number) => string): string => `${indent} ${indices.map(cell).join(" ")}`.trimEnd();
		lines.push(paint("muted", spread((index) => fit(String(index), size, "center"))));
		lines.push(indent + paint("axis", rule(borders, "top", widths)));
		spec.rows.forEach((row, i) => {
			if (i) lines.push(indent + paint("axis", rule(borders, "middle", widths)));
			const side = paint("axis", borders.side);
			const cells = indices.map((index) => {
				const text = row.texts[index] ?? "";
				if (dimmed(index)) return paint("muted", fit(glyphs === "ascii" ? `(${text})` : text, size, "center"));
				return paint(marks.has(index) ? series.indexOf(index) : "text", fit(text, size, "center"));
			});
			lines.push((indent && paint("text", fit(row.label, indent.length - 1, "right")) + " ") + side + cells.join(side) + side);
		});
		lines.push(indent + paint("axis", rule(borders, "bottom", widths)));
		if (indices.some((index) => marks.has(index))) {
			lines.push(`${indent} ${indices.map((index) => marks.has(index) ? paint(series.indexOf(index), fit(`${arrow}${marks.get(index)}`, size, "center")) : " ".repeat(size)).join(" ")}`.trimEnd());
		}
	}
	if (end < length) lines.push(paint("muted", `… ${length - end} more cells`));
	return [...heading(spec.title, [], "", style), ...lines];
}

/**
 * Up to 64 bits are one register, in one row where it fits. Longer layouts, such as packet headers,
 * are rows of 32 bits with the number of the first bit on the left.
 */
export function drawBits(spec: ChartSpec, style: ChartStyle): string[] {
	const total = spec.rows.reduce((sum, row) => sum + row.values[0]!, 0);
	const title = heading(spec.title, [], "", style);
	return [...title, ...(total <= 64 && drawRegister(spec.rows, total, style) || drawLayout(spec.rows, total, total <= 64, style))];
}

/** `undefined` when a name, value or bit number would not fit its field. */
function drawRegister(fields: readonly ChartRow[], total: number, { paint, width, glyphs }: ChartStyle): string[] | undefined {
	const borders = glyphs === "ascii" ? ASCII : BOX;
	let high = total;
	const ranges = fields.map((field) => {
		const top = high - 1;
		high -= field.values[0]!;
		return top === high ? `${top}` : `${top}–${high}`;
	});
	// In proportion to the bits, but wide enough for every name; tighter when the row has little room.
	const wanted = fields.map((field, i) => Math.max(visibleWidth(field.label), visibleWidth(field.texts[0]!), ranges[i]!.length));
	const widths = [[2, 2], [1, 2], [0, 2], [0, 0]].map(([scale, space]) => fields.map((field, i) => Math.max(field.values[0]! * scale!, wanted[i]! + space!)))
		.find((candidate) => candidate.reduce((sum, value) => sum + value + 1, 1) <= width);
	if (!widths) return undefined;
	const side = paint("axis", borders.side);
	const boxed = (texts: readonly string[]): string => side + texts.map((text, i) => paint(i % 8, fit(text, widths[i]!, "center"))).join(side) + side;
	return [
		paint("muted", ` ${ranges.map((range, i) => fit(range, widths[i]!, "center")).join(" ")}`.trimEnd()),
		paint("axis", rule(borders, "top", widths)),
		boxed(fields.map((field) => field.label)),
		...(fields.some((field) => field.texts[0]) ? [boxed(fields.map((field) => field.texts[0]!))] : []),
		paint("axis", rule(borders, "bottom", widths)),
		...sizes(fields, width, `${total} bits`).map((row) => paint("muted", row)),
	];
}

const sizes = (fields: readonly ChartRow[], width: number, ...more: string[]): string[] =>
	joinNotes([...more, ...fields.map((field) => `${field.label} ${field.values[0]}`)], width);

/** A register numbers its bits from the highest, on every width; a longer layout gives offsets. */

function drawLayout(fields: readonly ChartRow[], total: number, register: boolean, { paint, width, glyphs }: ChartStyle): string[] {
	const borders = glyphs === "ascii" ? ASCII : BOX;
	const gutter = String(total).length + 1;
	const perRow = width - gutter >= 65 ? 32 : width - gutter >= 33 ? 16 : 8;
	const rows: Array<Array<{ field: ChartRow; bits: number; index: number }>> = [];
	let position = 0;
	fields.forEach((field, index) => {
		for (let left = field.values[0]!; left > 0;) {
			if (position % perRow === 0) rows.push([]);
			const bits = Math.min(perRow - position % perRow, left);
			rows.at(-1)!.push({ field, bits, index });
			position += bits;
			left -= bits;
		}
	});

	// Two columns per bit, the second one for the border between fields.
	const edges = (row: number): Set<number> => {
		const at = new Set<number>();
		let bit = 0;
		for (const part of rows[row] ?? []) { at.add(bit * 2); bit += part.bits; at.add(bit * 2); }
		return at;
	};
	const border = (row: number): string => {
		const above = edges(row - 1), below = edges(row), end = Math.max(...above, ...below);
		return Array.from({ length: end + 1 }, (_, column) => {
			const up = above.has(column), down = below.has(column);
			if (!up && !down) return borders.line;
			const kind = up && down ? borders.middle : down ? borders.top : borders.bottom;
			return column === 0 ? kind[0] : column === end ? kind[2] : kind[1];
		}).join("");
	};
	const short = new Set<ChartRow>();
	const side = paint("axis", borders.side);
	const lines = rows.flatMap((parts, row) => [
		" ".repeat(gutter) + paint("axis", border(row)),
		paint("muted", String(register ? total - 1 - row * perRow : row * perRow).padStart(gutter - 1)) + ` ${side}${parts.map(({ field, bits, index }) => {
			const room = bits * 2 - 1;
			if (visibleWidth(field.label) > room) short.add(field);
			return paint(index % 8, fit(field.label, room, "center")) + side;
		}).join("")}`,
	]);
	lines.push(" ".repeat(gutter) + paint("axis", border(rows.length)));
	const values = fields.filter((field) => field.texts[0]).map((field) => `${field.label} = ${field.texts[0]}`);
	return [...lines, ...[...sizes([...short], width), ...joinNotes(values, width)].map((row) => paint("muted", row))];
}
