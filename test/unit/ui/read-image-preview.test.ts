import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { afterEach, test } from "node:test";
import { createReadToolDefinition, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { resetCapabilitiesCache, setCapabilities, type Component } from "@earendil-works/pi-tui";
import { makeReadImageRenderer } from "../../../src/ui/read-image-preview.ts";
import { pngFixture } from "../image/fixtures.ts";

type Render = NonNullable<ToolRenderers["renderResult"]>;
type Context = Parameters<Render>[3];
const theme = { appearance: "dark", fg: (_: string, value: string) => value } as Theme;
const native = createReadToolDefinition(process.cwd()) as ToolRenderers;
const nativeResult = native.renderResult!;
const readImageRenderer = makeReadImageRenderer();
const wrapped = readImageRenderer("read", () => native)!.renderResult!;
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
function redrawSignal() {
	let redraw!: () => void;
	const settled = new Promise<void>(resolve => { redraw = resolve; });
	return { settled, redraw };
}

test("native read keeps its call, notes and warnings, adding attachment pixels on first paint", async () => {
	process.env.NO_COLOR = "1";
	process.env.TERM_PROGRAM = "herdr";
	delete process.env.PI_IMAGE_PROTOCOL;
	caps("kitty");
	assert.equal(readImageRenderer("read", () => native)!.renderCall, native.renderCall);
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
	assert.equal(readImageRenderer("write", () => native), native);
	assert.equal(readImageRenderer("read", () => undefined), undefined);
	const callOnly = { renderCall: native.renderCall! };
	assert.equal(readImageRenderer("read", () => callOnly), callOnly);
	const marker = { invalidate() {}, render: () => ["original body"] };
	const render = readImageRenderer("read", () => ({ renderResult: () => marker }))!.renderResult!;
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
		const configured = makeReadImageRenderer(() => protocol)("read", () => ({ renderResult: () => marker }))!.renderResult!;
		assert.equal(configured(result, { expanded: false, isPartial: false }, theme, context()), marker);
	}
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
	const replay = makeReadImageRenderer(() => { settingsCalls++; throw new Error("unbound extension"); })("read", () => native)!.renderResult!;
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
