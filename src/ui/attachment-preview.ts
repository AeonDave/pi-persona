import { setImmediate } from "node:timers/promises";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { Theme, ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { Container, getCapabilities, Text, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { useNativeImagePreview, type RgbaImage } from "../core/image-preview.ts";
import { Semaphore } from "../orchestration/parallel.ts";
import { configuredHerdrProtocol, createCellImagePreview, type ConfiguredImageProtocol } from "./image-preview.ts";
import { compactInlineText } from "./presentation.ts";

const MAX_PREVIEWS = 6;
interface Batch {
	images: ImageContent[];
	started: boolean;
	redraw: (() => void) | undefined;
	thumbnails?: (RgbaImage | string)[];
}

// A restore can paint many rows. Queue weak references, decode one attachment at a time,
// yield between pages and invalidate only once per result. Never open a path from tool text.
const conversions = new Semaphore(1);
function queueThumbnails(reference: WeakRef<Batch>): void {
	void conversions.with(async () => {
		const thumbnails: (RgbaImage | string)[] = [];
		await setImmediate();
		const batch = reference.deref();
		if (!batch?.redraw) return;
		for (const image of batch.images) {
			if (thumbnails.length) await setImmediate();
			if (!batch.redraw) return;
			try {
				const { loadAttachmentThumbnail } = await import("../image/local-image.ts");
				thumbnails.push(await loadAttachmentThumbnail(image.data, image.mimeType));
			} catch (error) {
				const cause = error instanceof Error ? compactInlineText(error.message, { maxChars: 120 }) : "Image decoding failed";
				thumbnails.push(`Image preview unavailable. ${cause}. Open the original image to view it.`);
			}
		}
		batch.thumbnails = thumbnails;
		try { batch.redraw?.(); }
		catch { /* The terminal can close while an attachment is being converted. */ }
	});
}

/** Align variable-size tiles without counting ANSI sequences as columns. */
function tileRows(tiles: Component[], width: number, expanded: boolean): string[] {
	const columns = expanded ? Math.min(3, tiles.length) : tiles.length;
	const gap = width >= 2 * columns - 1 ? " " : "";
	const cellWidth = Math.floor((width - (columns - 1) * gap.length) / columns);
	const lines: string[] = [];
	for (let i = 0; i < tiles.length; i += columns) {
		const row = tiles.slice(i, i + columns).map(tile => tile.render(cellWidth));
		const height = Math.max(...row.map(tile => tile.length));
		for (let y = 0; y < height; y++) {
			lines.push(row.map(tile => {
				const line = tile[y] ?? "";
				return line + " ".repeat(Math.max(0, cellWidth - visibleWidth(line)));
			}).join(gap));
		}
	}
	return lines;
}

/** One horizontal strip when collapsed, at most two rows of larger previews when expanded. */
function contactSheet(batch: Batch, count: number, theme: Theme, expanded: boolean): Component {
	let tiles: Component[] | undefined;
	let cached: { width: number; lines: string[] } | undefined;
	return {
		invalidate() { cached = undefined; tiles?.forEach(tile => tile.invalidate()); },
		render(width) {
			if (width <= 0) return [];
			if (!batch.started && batch.redraw) {
				batch.started = true;
				queueThumbnails(new WeakRef(batch));
			}
			if (!batch.thumbnails) return [];
			tiles ??= batch.thumbnails.map(item => typeof item === "string"
				? new Text(theme.fg("warning", count === 1 ? item : "!"), 0, 0)
				: createCellImagePreview(item, { theme, expanded, mode: "auto" }));
			if (count === 1) return tiles[0]!.render(width);

			if (cached?.width === width) return cached.lines;
			const shown = tiles.slice(0, width);
			const lines = tileRows(shown, width, expanded);
			const notes: string[] = [];
			if (shown.length < count) notes.push(`Showing ${shown.length} of ${count} images`);
			if (batch.thumbnails.some(item => typeof item === "string")) notes.push("! Preview unavailable");
			if (notes.length) lines.unshift(theme.fg("muted", truncateToWidth(notes.join(" · "), width)));
			cached = { width, lines };
			return lines;
		},
	};
}

class AttachmentBody extends Container {
	readonly body: Component;
	constructor(body: Component, preview: Component) {
		super();
		this.body = body;
		this.addChild(body);
		this.addChild(preview);
	}
}

/** Nested reads have no tool rows: codemode's final image() blocks belong to the outer row. */
export function makeAttachmentRenderer(readSetting?: ConfiguredImageProtocol): ToolRendererResolver {
	const batches = new WeakMap<object, Batch>();
	return (name, next) => {
		const renderers = next();
		const renderResult = renderers?.renderResult;
		if ((name !== "read" && name !== "codemode") || !renderResult) return renderers;
		return { ...renderers, renderResult(result, options, theme, context) {
			const last = context.lastComponent;
			const body = renderResult(result, options, theme, last instanceof AttachmentBody ? { ...context, lastComponent: last.body } : context);
			let batch = batches.get(context.state);
			const images = context.showImages && !options.isPartial && !context.isError
				? result.content.filter(block => block.type === "image") : [];
			if (!images.length || (name === "read" && images.length !== 1) || useNativeImagePreview(getCapabilities().images, process.env.TERM_PROGRAM,
				configuredHerdrProtocol(readSetting) ?? process.env.PI_IMAGE_PROTOCOL)) {
				if (batch) {
					batch.redraw = undefined;
					batches.delete(context.state);
				}
				return body;
			}
			const visible = images.slice(0, MAX_PREVIEWS);
			if (!batch || batch.images.length !== visible.length || batch.images.some((old, i) =>
				old.data !== visible[i]!.data || old.mimeType !== visible[i]!.mimeType)) {
				if (batch) batch.redraw = undefined;
				batch = { images: visible, started: false, redraw: context.invalidate };
				batches.set(context.state, batch);
			} else {
				batch.redraw = context.invalidate;
			}
			return new AttachmentBody(body, contactSheet(batch, images.length, theme, options.expanded));
		} };
	};
}
