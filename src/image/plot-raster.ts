/**
 * The plotting area as native graphics: smooth lines on a transparent background. Every terminal row is
 * its own image, exactly one cell high. Axis text can then share the row, and scrolling, cropping and
 * partial redraws treat it like any other line of text.
 */
import type { Rgb } from "../core/image-preview.ts";
import { encodeRasterPng } from "./png.ts";

export interface RasterPlotOptions {
	cell: { widthPx: number; heightPx: number };
	/** Color of each series. */
	colors: readonly Rgb[];
	grid: Rgb;
	/** Terminal sequence that shows a PNG of `columns` × 1 cells. */
	place: (pngBase64: string, columns: number, size: { width: number; height: number }) => string;
}

/** Enough for sharp lines; the terminal scales larger cells. Also bounds memory, whatever size it reports. */
const MAX_CELL = { widthPx: 20, heightPx: 48 };

export function createRasterPlot(columns: number, rows: number, grid: readonly number[], options: RasterPlotOptions) {
	const scale = Math.min(1, MAX_CELL.widthPx / options.cell.widthPx, MAX_CELL.heightPx / options.cell.heightPx);
	const cellWidth = Math.max(1, Math.round(options.cell.widthPx * scale)), cellHeight = Math.max(1, Math.round(options.cell.heightPx * scale));
	const width = columns * cellWidth, height = rows * cellHeight;
	const radius = Math.max(0.7, cellWidth / 10);
	const layers = new Map<number, Uint8Array>();

	/** Cover the pixels within `reach` of a segment, with a soft edge one pixel wide. */
	const stroke = (series: number, ax: number, ay: number, bx: number, by: number, reach: number): void => {
		let layer = layers.get(series);
		if (!layer) layers.set(series, layer = new Uint8Array(width * height));
		const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
		const margin = reach + 1;
		const bottom = Math.min(height - 1, Math.ceil(Math.max(ay, by) + margin));
		for (let y = Math.max(0, Math.floor(Math.min(ay, by) - margin)); y <= bottom; y++) {
			const right = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + margin));
			for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - margin)); x <= right; x++) {
				const px = x + 0.5 - ax, py = y + 0.5 - ay;
				const along = length ? Math.max(0, Math.min(1, (px * dx + py * dy) / length)) : 0;
				const cover = Math.round(255 * Math.max(0, Math.min(1, reach + 0.5 - Math.hypot(px - along * dx, py - along * dy))));
				const i = y * width + x;
				if (cover > layer[i]!) layer[i] = cover;
			}
		}
	};

	return {
		hidden: () => {
			const order = [...layers];
			return order.filter(([, layer], i) => layer.every((cover, at) => cover < 128 || order.slice(i + 1).some(([, above]) => above[at]! >= 128))).map(([series]) => series);
		},
		line(x0: number, y0: number, x1: number, y1: number, series: number): void {
			stroke(series, x0 * cellWidth, y0 * cellHeight, x1 * cellWidth, y1 * cellHeight, radius);
		},
		dot(x: number, y: number, series: number): void {
			stroke(series, x * cellWidth, y * cellHeight, x * cellWidth, y * cellHeight, radius * 2.6);
		},
		rows(): string[] {
			const guides = new Set(grid.map((row) => Math.floor((row + 0.5) * cellHeight)));
			return Array.from({ length: rows }, (_, row) => {
				const data = new Uint8Array(width * cellHeight * 4);
				for (let y = 0; y < cellHeight; y++) {
					const line = row * cellHeight + y;
					for (let x = 0; x < width; x++) {
						const target = (y * width + x) * 4;
						if (guides.has(line)) data.set([...options.grid, 110], target);
						for (const [series, layer] of layers) {
							const cover = layer[line * width + x]!;
							if (!cover) continue;
							const color = options.colors[series % options.colors.length]!;
							const over = cover / 255, under = data[target + 3]! / 255 * (1 - over), alpha = over + under;
							for (let c = 0; c < 3; c++) data[target + c] = Math.round((color[c]! * over + data[target + c]! * under) / alpha);
							data[target + 3] = Math.round(alpha * 255);
						}
					}
				}
				return options.place(encodeRasterPng({ width, height: cellHeight, data }).toString("base64"), columns, { width, height: cellHeight });
			});
		},
	};
}
