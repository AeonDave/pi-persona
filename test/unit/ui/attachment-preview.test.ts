import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { afterEach, test } from "node:test";
import { createReadToolDefinition, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { getCapabilities, resetCapabilitiesCache, setCapabilities, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { makeAttachmentRenderer } from "../../../src/ui/attachment-preview.ts";
import { useHerdrImageCells } from "../../../src/ui/image-preview.ts";
import { pngFixture } from "../image/fixtures.ts";

type Render = NonNullable<ToolRenderers["renderResult"]>;
type Context = Parameters<Render>[3];
const theme = { appearance: "dark", fg: (_: string, value: string) => value } as Theme;
const native = createReadToolDefinition(process.cwd()) as ToolRenderers;
const nativeResult = native.renderResult!;
const renderer = makeAttachmentRenderer();
const wrapped = renderer("read", () => native)!.renderResult!;
const attachment = { type: "image" as const, data: pngFixture().toString("base64"), mimeType: "image/png" };
const result = { content: [{ type: "text" as const, text: "resized image" }, attachment], details: { imageUnsupportedByModel: "text model" } };
const env = { TERM_PROGRAM: process.env.TERM_PROGRAM, PI_IMAGE_PROTOCOL: process.env.PI_IMAGE_PROTOCOL, NO_COLOR: process.env.NO_COLOR };
afterEach(() => {
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	resetCapabilitiesCache();
});

function context(patch: Partial<Context> = {}): Context {
	return { args: { path: "unavailable.png" }, toolCallId: "read-1", invalidate() {}, lastComponent: undefined,
		state: {}, cwd: process.cwd(), executionStarted: true, argsComplete: true, isPartial: false, expanded: false,
		showImages: true, isError: false, durationMs: 1, outputPad: 1,
		keyText: () => "alt+e", keyHint: (_id, description) => description, ...patch };
}
function draw(input: Parameters<Render>[0], ctx: Context): Component {
	return wrapped(input, { expanded: ctx.expanded, isPartial: ctx.isPartial }, theme, ctx);
}
function caps(images: "kitty" | "iterm2" | null) {
	setCapabilities({ images, trueColor: true, hyperlinks: false });
}
// Pi's transcript keeps a row alive and the conversion queue holds it weakly. Here the row, its signal
// and the waiting test only reference each other: without a root, a collection frees them all and the file hangs.
const waiting = new Set<Promise<void>>();
function redrawSignal() {
	let redraw!: () => void;
	const settled = new Promise<void>(resolve => { redraw = resolve; });
	waiting.add(settled);
	return { settled, redraw };
}

test("Herdr fallback preserves other capabilities and never undoes a later host change", () => {
	process.env.TERM_PROGRAM = "herdr";
	delete process.env.PI_IMAGE_PROTOCOL;
	caps("kitty");
	const original = getCapabilities();
	const release = useHerdrImageCells(() => "auto");
	assert.ok(release);
	assert.deepEqual(getCapabilities(), { ...original, images: null });
	caps("iterm2");
	const replacement = getCapabilities();
	release();
	assert.equal(getCapabilities(), replacement);
	assert.equal(useHerdrImageCells(() => undefined), undefined);
	process.env.TERM_PROGRAM = "kitty";
	caps("kitty");
	assert.equal(useHerdrImageCells(() => undefined), undefined);
	assert.equal(getCapabilities().images, "kitty");
});

test("native read keeps its call, notes and warnings, adding attachment pixels on first paint", async () => {
	process.env.NO_COLOR = "1";
	process.env.TERM_PROGRAM = "herdr";
	delete process.env.PI_IMAGE_PROTOCOL;
	caps("kitty");
	assert.equal(renderer("read", () => native)!.renderCall, native.renderCall);
	const saved = JSON.stringify(result);
	let redraws = 0;
	const { settled, redraw } = redrawSignal();
	const ctx = context({ invalidate() { redraws++; redraw(); } });
	const component = draw(result, ctx);
	await setImmediate();
	assert.equal(redraws, 0, "building a restored row does not decode its image");
	const before = component.render(60).join("\n");
	assert.match(before, /text model does not support images/);
	await settled;
	assert.match(component.render(60).at(-1)!, /@@$/, "white thumbnail paints light ASCII cells");
	const expanded = draw(result, { ...ctx, lastComponent: component, expanded: true });
	assert.match(expanded.render(60).join("\n"), /resized image/);
	assert.match(expanded.render(60).at(-1)!, /@@$/);
	await setImmediate();
	assert.equal(redraws, 1, "resizing or expanding reuses the attachment thumbnail");
	assert.equal(JSON.stringify(result), saved);
});

test("other tools, absent result renderers, disabled, native, partial, errors, text and multiple images pass through", () => {
	assert.equal(renderer("write", () => native), native);
	assert.equal(renderer("read", () => undefined), undefined);
	const callOnly = { renderCall: native.renderCall! };
	assert.equal(renderer("read", () => callOnly), callOnly);
	const marker = { invalidate() {}, render: () => ["original body"] };
	const render = renderer("read", () => ({ renderResult: () => marker }))!.renderResult!;
	const text = { content: [{ type: "text" as const, text: "file.png" }], details: {} };
	caps(null);
	const cases: [Parameters<Render>[0], Context][] = [[text, context()], [result, context({ showImages: false })], [result, context({ isError: true })],
		[result, context({ isPartial: true })], [{ content: [attachment, attachment], details: {} }, context()]];
	for (const [input, ctx] of cases) {
		assert.equal(render(input, { expanded: false, isPartial: ctx.isPartial }, theme, ctx), marker);
	}
	for (const protocol of ["kitty", "iterm2"] as const) {
		caps(protocol);
		process.env.TERM_PROGRAM = "kitty";
		assert.equal(render(result, { expanded: false, isPartial: false }, theme, context()), marker);
		process.env.TERM_PROGRAM = "herdr";
		process.env.PI_IMAGE_PROTOCOL = protocol;
		assert.equal(render(result, { expanded: false, isPartial: false }, theme, context()), marker);
		delete process.env.PI_IMAGE_PROTOCOL;
		const configured = makeAttachmentRenderer(() => protocol)("read", () => ({ renderResult: () => marker }))!.renderResult!;
		assert.equal(configured(result, { expanded: false, isPartial: false }, theme, context()), marker);
	}
});

test("codemode composes the installed renderer with a bounded strip, retaining its state across expansion", async () => {
	process.env.NO_COLOR = "1";
	caps(null);
	const images = Array.from({ length: 7 }, () => ({ ...attachment, data: pngFixture(24, 48).toString("base64") }));
	const input = { content: [{ type: "text" as const, text: "script output" }, ...images], details: {} };
	const saved = JSON.stringify(input);
	const { settled, redraw } = redrawSignal();
	let redraws = 0;
	const ctx = context({ invalidate() { redraws++; redraw(); } });
	const marker = { invalidate() {}, render: () => ["original body"] };
	const previous: (Component | undefined)[] = [];
	const render = renderer("codemode", () => ({
		renderResult(received, _options, _theme, { lastComponent }) {
			assert.deepEqual(received, input);
			previous.push(lastComponent);
			return marker;
		},
	}))!.renderResult!;
	const initial = render(input, { expanded: false, isPartial: false }, theme, ctx);
	assert.notEqual(initial, marker, "codemode needs the same fallback as read");
	await setImmediate();
	assert.equal(redraws, 0, "building a row is lazy");
	initial.render(80);
	await settled;
	const compact = initial.render(80);
	assert.equal(compact[0], "original body");
	assert.equal(compact.filter(line => line.includes("@")).length, 12);
	assert.equal(compact.at(-1)!.match(/@+/g)?.length, 6);
	assert.match(compact.join("\n"), /6 of 7/);
	const large = render(input, { expanded: true, isPartial: false }, theme, { ...ctx, expanded: true, lastComponent: initial });
	assert.deepEqual(previous, [undefined, marker]);
	assert.ok(large.render(120).filter(line => line.includes("@")).length > 12);
	for (const width of [1, 2, 5, 6, 12, 31, 120]) {
		for (const component of [initial, large]) {
			const rows = component.render(width).slice(1);
			assert.ok(rows.every(row => visibleWidth(row) <= width), `fits ${width} columns`);
			assert.ok(rows.length <= (component === initial ? 13 : 57));
		}
	}
	await setImmediate();
	assert.equal(redraws, 1, "one conversion batch per row, not per resize, expansion or attachment");
	assert.equal(JSON.stringify(input), saved);
});

test("codemode keeps valid neighbors of a bad image and never follows a saved path", async () => {
	process.env.NO_COLOR = "1";
	caps(null);
	const { settled, redraw } = redrawSignal();
	const marker = { invalidate() {}, render: () => ["before"] };
	const render = renderer("codemode", () => ({ renderResult: () => marker }))!.renderResult!;
	const bad = { ...attachment, data: "not-an-image" };
	const input = { content: [bad, { type: "text" as const, text: "[Image saved to file.png]" }, attachment], details: {} };
	const options = { expanded: false, isPartial: false };
	for (const patch of [{ showImages: false }, { isPartial: true }, { isError: true }]) {
		assert.equal(render(input, { ...options, isPartial: !!patch.isPartial }, theme, context(patch)), marker);
	}
	caps("kitty");
	process.env.TERM_PROGRAM = "kitty";
	assert.equal(render(input, options, theme, context()), marker);
	caps(null);
	const preview = render(input, options, theme, context({ invalidate: redraw }));
	assert.notEqual(preview, marker);
	preview.render(60);
	await settled;
	assert.match(preview.render(60).join("\n"), /!.*@@/);
});

test("a bad attachment reports a bounded actionable diagnostic once, and changing the result clears it", async () => {
	caps(null);
	const { settled, redraw } = redrawSignal();
	let redraws = 0;
	const ctx = context({ invalidate() { redraws++; redraw(); } });
	const malformed = { content: [{ ...attachment, data: "!!!!" }], details: {} };
	const failed = draw(malformed, ctx);
	failed.render(60);
	await settled;
	assert.match(failed.render(120).join("\n"), /preview unavailable.*(?:open|convert)/i);
	const nativeAgain = draw(result, { ...ctx, showImages: false, lastComponent: failed });
	assert.deepEqual(nativeAgain.render(120), nativeResult(result, { expanded: false, isPartial: false }, theme, ctx).render(120));
	await setImmediate();
	assert.equal(redraws, 1);
});

test("replaced image work cannot invalidate the new result", async () => {
	caps(null);
	let redraws = 0;
	const ctx = context({ invalidate() { redraws++; } });
	const first = draw(result, ctx);
	first.render(60);
	draw({ content: [], details: {} }, { ...ctx, lastComponent: first });
	await setImmediate();
	await setImmediate();
	assert.equal(redraws, 0);
});

test("replay tolerates an unbound settings API and a terminal closed during conversion", async () => {
	caps("kitty");
	process.env.TERM_PROGRAM = "herdr";
	delete process.env.PI_IMAGE_PROTOCOL;
	process.env.NO_COLOR = "1";
	let settingsCalls = 0;
	const replay = makeAttachmentRenderer(() => { settingsCalls++; throw new Error("unbound extension"); })("read", () => native)!.renderResult!;
	const { settled, redraw } = redrawSignal();
	const ctx = context({ invalidate() { redraw(); throw new Error("closed terminal"); } });
	const options = { expanded: false, isPartial: false };
	const component = replay(result, options, theme, ctx);
	component.render(60);
	await settled;
	await setImmediate();
	assert.match(component.render(60).at(-1)!, /@@$/);
	assert.equal(settingsCalls, 1);
	// HTML export uses showImages=false; plain terminals and unambiguous graphics need no settings.
	replay(result, options, theme, { ...ctx, showImages: false }).render(60);
	caps(null);
	replay(result, options, theme, ctx);
	caps("kitty");
	process.env.TERM_PROGRAM = "kitty";
	replay(result, options, theme, ctx);
	assert.equal(settingsCalls, 1);
});
