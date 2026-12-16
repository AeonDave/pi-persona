import type { Theme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getCellDimensions, Image, setCapabilities, visibleWidth, type Component } from "@earendil-works/pi-tui";
import {
	IMAGE_MAX_AXIS, IMAGE_MAX_FILE_BYTES, IMAGE_MAX_PIXELS, IMAGE_MAX_PNG_BASE64,
	IMAGE_NATIVE_HEIGHT, IMAGE_NATIVE_WIDTH, IMAGE_THUMBNAIL_AXIS,
	boundedBase64ByteLength, nativeImageColumns, renderImageCells, useNativeImagePreview,
	type ImagePreviewData, type ImagePreviewMode, type PreviewColor, type RgbaImage,
} from "../core/image-preview.ts";

interface CellImagePreviewContext { theme: Theme; expanded: boolean; mode: ImagePreviewMode }
export interface ImagePreviewContext extends CellImagePreviewContext { showImages: boolean }
export type ConfiguredImageProtocol = () => string | false | undefined;

/** Pi's effective graphics capability alone cannot distinguish auto-detected Herdr from an explicit selection. */
export function configuredHerdrProtocol(readSetting?: ConfiguredImageProtocol): "kitty" | "iterm2" | undefined {
	if (!readSetting || process.env.TERM_PROGRAM?.toLowerCase() !== "herdr" || !getCapabilities().images) return undefined;
	try {
		const protocol = readSetting();
		if (protocol === "kitty" || protocol === "iterm2") return protocol;
	} catch { /* Pi can replay tool rows before the extension settings API has been bound. */ }
	return undefined;
}

/**
 * Pi appends one native Image per attachment *after* renderResult. A renderer alone cannot
 * prevent those reservations. Treat auto-detected Kitty in Herdr as a cell terminal for the
 * lifetime of this TUI, like pi-tui's own temporary fallback on alternate screens. Leave Pi's
 * settings, capability overrides, and explicit protocol selections alone.
 */
export function useHerdrImageCells(readSetting: ConfiguredImageProtocol): (() => void) | undefined {
	if (process.env.TERM_PROGRAM?.toLowerCase() !== "herdr") return;
	const caps = getCapabilities();
	if (caps.images !== "kitty" || useNativeImagePreview(caps.images, process.env.TERM_PROGRAM,
		configuredHerdrProtocol(readSetting) ?? process.env.PI_IMAGE_PROTOCOL)) return;
	const cells = { ...caps, images: null };
	setCapabilities(cells);
	return () => {
		// A settings change or another component may have replaced our cached capabilities.
		if (getCapabilities() === cells) setCapabilities(caps);
	};
}

const PREVIEW_COLUMNS = 60;

function previewHeight(expanded: boolean): number {
	return expanded ? 20 : 8;
}

function terminalPreviewStyle(mode: ImagePreviewMode) {
	const caps = getCapabilities();
	const term = (process.env.TERM ?? "").toLowerCase();
	const locale = (process.env.LC_ALL ?? process.env.LC_CTYPE ?? process.env.LANG ?? "").toLowerCase();
	const noColor = process.env.NO_COLOR !== undefined || term === "dumb";
	const unicode = !noColor && (!locale || /utf-?8/.test(locale)) && mode !== "ascii";
	let color: PreviewColor = "none";
	if (unicode) color = caps.trueColor ? "truecolor" : term.includes("256color") ? "256" : "16";
	return { caps, unicode, color };
}

function createCellPreview(raster: RgbaImage, context: CellImagePreviewContext) {
	let previous: { width: number; height: number; mode: ImagePreviewMode; appearance: Theme["appearance"]; color: PreviewColor; rows: string[] } | undefined;
	return {
		invalidate() { previous = undefined; },
		render(width: number, style?: ReturnType<typeof terminalPreviewStyle>) {
			if (width <= 0) return [];
			const { mode, theme } = context;
			const height = previewHeight(context.expanded);
			const { appearance } = theme;
			const { color, unicode } = style ?? terminalPreviewStyle(mode);
			if (previous && previous.width === width && previous.height === height && previous.mode === mode
				&& previous.appearance === appearance && previous.color === color) {
				return previous.rows;
			}
			const cells = renderImageCells(raster, {
				width: Math.min(width, PREVIEW_COLUMNS),
				height,
				color,
				unicode,
				background: appearance === "light" ? [255, 255, 255] : [0, 0, 0],
			});
			const columns = cells.reduce((maximum, line) => Math.max(maximum, visibleWidth(line)), 0);
			const padding = " ".repeat(Math.max(0, Math.floor((width - columns) / 2)));
			const rows = cells.map(line => padding + line);
			previous = { width, height, mode, appearance, color, rows };
			return rows;
		},
	};
}

/** Draw the raster with terminal cells, independent of any advertised graphics protocol. */
export function createCellImagePreview(raster: RgbaImage, context: CellImagePreviewContext): Component {
	return createCellPreview(raster, context);
}

/** Saved tool details are untrusted; check lengths before decoding anything. */
export function isImagePreviewData(value: unknown): value is ImagePreviewData {
	if (!value || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	const bounded = (n: unknown, max: number): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= max;
	if (typeof v.path !== "string" || v.path.length > 4096 || typeof v.sourceMime !== "string" || v.sourceMime.length > 100) return false;
	if (!bounded(v.sourceBytes, IMAGE_MAX_FILE_BYTES) || !bounded(v.sourceWidth, IMAGE_MAX_AXIS) || !bounded(v.sourceHeight, IMAGE_MAX_AXIS)) return false;
	if (v.sourceWidth * v.sourceHeight > IMAGE_MAX_PIXELS || !bounded(v.width, IMAGE_NATIVE_WIDTH) || !bounded(v.height, IMAGE_NATIVE_HEIGHT) || v.frame !== "first") return false;
	const maxPngBytes = Math.floor(IMAGE_MAX_PNG_BASE64 / 4) * 3;
	if (typeof v.pngBase64 !== "string" || typeof boundedBase64ByteLength(v.pngBase64, maxPngBytes) !== "number") return false;
	// Read only the fixed PNG header after the length/character checks; never decode an entire
	// untrusted historical image just to decide which terminal protocol to use.
	const header = Buffer.from(v.pngBase64.slice(0, 32), "base64");
	if (header.length < 24 || !header.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || header.readUInt32BE(8) !== 13 || header.toString("ascii", 12, 16) !== "IHDR" || header.readUInt32BE(16) !== v.width || header.readUInt32BE(20) !== v.height) return false;
	if (!v.thumbnail || typeof v.thumbnail !== "object") return false;
	const t = v.thumbnail as Record<string, unknown>;
	if (!bounded(t.width, IMAGE_THUMBNAIL_AXIS) || !bounded(t.height, IMAGE_THUMBNAIL_AXIS)) return false;
	const thumbnailBytes = t.width * t.height * 4;
	return boundedBase64ByteLength(t.rgbaBase64, thumbnailBytes) === thumbnailBytes;
}

/** Pi owns graphics protocols and alternate-screen overrides; uncertain Herdr output uses cells. */
export function createImagePreview(data: ImagePreviewData, context: ImagePreviewContext, readSetting?: ConfiguredImageProtocol): Component {
	if (!isImagePreviewData(data)) return { invalidate() {}, render: (width) => width > 0 ? ["Image preview unavailable".slice(0, width)] : [] };
	const maxHeight = previewHeight(context.expanded);
	const native = new Image(data.pngBase64, "image/png", { fallbackColor: (text) => context.theme.fg("dim", text) },
		{ maxWidthCells: PREVIEW_COLUMNS, maxHeightCells: maxHeight }, { widthPx: data.width, heightPx: data.height });
	const raster = { width: data.thumbnail.width, height: data.thumbnail.height, data: Buffer.from(data.thumbnail.rgbaBase64, "base64") };
	const cell = createCellPreview(raster, context);
	const configured = context.showImages && context.mode === "auto" ? configuredHerdrProtocol(readSetting) : undefined;
	let previousProtocol: ReturnType<typeof getCapabilities>["images"] | undefined;
	let previousCellWidth: number | undefined;
	let previousCellHeight: number | undefined;
	return {
		invalidate() { native.invalidate(); cell.invalidate(); },
		render(width) {
			if (width <= 0) return [];
			if (!context.showImages) return ["Image previews disabled".slice(0, width)];
			const style = terminalPreviewStyle(context.mode);
			const { caps, unicode } = style;
			if (caps.images !== previousProtocol) { native.invalidate(); previousProtocol = caps.images; }
			if (context.mode === "auto" && unicode && useNativeImagePreview(caps.images, process.env.TERM_PROGRAM, configured ?? process.env.PI_IMAGE_PROTOCOL)) {
				const cells = getCellDimensions();
				if (cells.widthPx !== previousCellWidth || cells.heightPx !== previousCellHeight) {
					native.invalidate(); previousCellWidth = cells.widthPx; previousCellHeight = cells.heightPx;
				}
				// Use the host's own reservation geometry, including Kitty's cell aspect adjustment.
				const columns = nativeImageColumns(data, Math.max(1, Math.min(width - 2, PREVIEW_COLUMNS)), maxHeight, cells, caps.images === "kitty");
				const padding = " ".repeat(Math.max(0, Math.floor((width - columns) / 2)));
				return native.render(width).map(line => line ? padding + line : line);
			}
			return cell.render(width, style);
		},
	};
}
