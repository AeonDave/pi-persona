/** Connects `viz` blocks to Pi: the Markdown transformer, the live theme and native graphics. */
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { createRasterPlot } from "../image/plot-raster.ts";
import type { ConfiguredImageProtocol } from "../ui/image-preview.ts";
import { createVizTransformer } from "../ui/viz/markdown.ts";

export function installViz(pi: ExtensionAPI, configuredProtocol: ConfiguredImageProtocol): void {
	// Pi's theme object always reads the current theme. It stays valid while a closing session is redrawn.
	let theme: Theme | undefined;
	let raster: typeof createRasterPlot | undefined;
	pi.registerMarkdownTransformer(createVizTransformer({
		theme: () => theme,
		raster: () => raster,
		configuredProtocol,
		settings: () => {
			const settings = pi.getSettings();
			return { showImages: settings.terminal?.showImages !== false, outputPad: settings.outputPad === 0 ? 0 : 1 };
		},
	}), { messageTypes: ["user", "assistant", "summary"] });
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		theme = ctx.ui.theme;
		// Even where graphics are off now: Pi hides iTerm2 images in fullscreen and brings them back outside it.
		raster ??= (await import("../image/plot-raster.ts")).createRasterPlot;
	});
}
