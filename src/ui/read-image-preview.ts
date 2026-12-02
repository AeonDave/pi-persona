import { setImmediate } from "node:timers/promises";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { Theme, ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { Container, getCapabilities, Text, type Component } from "@earendil-works/pi-tui";
import { useNativeImagePreview, type RgbaImage } from "../core/image-preview.ts";
import { Semaphore } from "../orchestration/parallel.ts";
import { configuredHerdrProtocol, createCellImagePreview, type ConfiguredImageProtocol } from "./image-preview.ts";
import { compactInlineText } from "./presentation.ts";

interface Thumbnail {
	image: ImageContent;
	started: boolean;
	redraw: (() => void) | undefined;
	raster?: RgbaImage;
	error?: string;
}

// A history restore can paint many rows at once. Yield between conversions, and keep only
// weak references to queued rows so discarded histories do not retain their attachments.
const conversions = new Semaphore(1);
function queueThumbnail(reference: WeakRef<Thumbnail>): void {
	void conversions.with(async () => {
		await setImmediate();
		const thumbnail = reference.deref();
		if (!thumbnail?.redraw) return;
		try {
			const { loadAttachmentThumbnail } = await import("../image/local-image.ts");
			thumbnail.raster = await loadAttachmentThumbnail(thumbnail.image.data, thumbnail.image.mimeType);
		} catch (error) {
			const cause = error instanceof Error ? compactInlineText(error.message, { maxChars: 120 }) : "Image decoding failed";
			thumbnail.error = `Image preview unavailable. ${cause}. Open the original image to view it.`;
		}
		try { thumbnail.redraw?.(); }
		catch { /* The terminal can close while an attachment is being converted. */ }
	});
}

class ReadImageBody extends Container {
	readonly body: Component;

	constructor(body: Component, thumbnail: Thumbnail, theme: Theme, expanded: boolean) {
		super();
		this.body = body;
		this.addChild(body);
		let preview: Component | undefined;
		this.addChild({
			invalidate() { preview?.invalidate(); },
			render(width) {
				if (width <= 0) return [];
				if (!thumbnail.started && thumbnail.redraw) {
					thumbnail.started = true;
					queueThumbnail(new WeakRef(thumbnail));
				}
				if (thumbnail.raster) preview ??= createCellImagePreview(thumbnail.raster, { theme, expanded, mode: "auto" });
				else if (thumbnail.error) preview ??= new Text(theme.fg("warning", thumbnail.error), 0, 0);
				return preview?.render(width) ?? [];
			},
		});
	}
}

/** Decorate the installed read renderer; Pi keeps the attachment, execution and native graphics. */
export function makeReadImageRenderer(readSetting?: ConfiguredImageProtocol): ToolRendererResolver {
	const thumbnails = new WeakMap<object, Thumbnail>();
	return (name, next) => {
		const renderers = next();
		const renderResult = renderers?.renderResult;
		if (name !== "read" || !renderResult) return renderers;
		return { ...renderers, renderResult(result, options, theme, context) {
			const last = context.lastComponent;
			const body = renderResult(result, options, theme, last instanceof ReadImageBody ? { ...context, lastComponent: last.body } : context);
			let thumbnail = thumbnails.get(context.state);
			const images = context.showImages && !options.isPartial && !context.isError
				? result.content.filter(block => block.type === "image") : [];
			const image = images.length === 1 ? images[0] : undefined;
			if (!image || useNativeImagePreview(getCapabilities().images, process.env.TERM_PROGRAM,
				configuredHerdrProtocol(readSetting) ?? process.env.PI_IMAGE_PROTOCOL)) {
				if (thumbnail) {
					thumbnail.redraw = undefined;
					thumbnails.delete(context.state);
				}
				return body;
			}
			if (!thumbnail || thumbnail.image.data !== image.data || thumbnail.image.mimeType !== image.mimeType) {
				if (thumbnail) thumbnail.redraw = undefined;
				thumbnail = { image, started: false, redraw: context.invalidate };
				thumbnails.set(context.state, thumbnail);
			} else {
				thumbnail.redraw = context.invalidate;
			}
			return new ReadImageBody(body, thumbnail, theme, options.expanded);
		} };
	};
}
