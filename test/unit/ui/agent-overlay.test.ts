import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, KeybindingsManager, TUI_KEYBINDINGS, type TUI, visibleWidth } from "@earendil-works/pi-tui";

import { AgentOverlay, type AgentOverlayActions, composeAgentRow } from "../../../src/ui/agent-overlay.ts";
import { type AddNodeInput, type AgentNode, AgentTree } from "../../../src/ui/agent-tree.ts";

const THEME = { fg: (_role: string, s: string) => s, bold: (s: string) => s } as unknown as Theme;
const TUI_STUB = { requestRender: () => {} } as unknown as TUI;

test("F9 bounds every view to its host allocation and rebuilds on a height-only resize", (t) => {
	const tree = new AgentTree();
	for (let i = 0; i < 40; i++) tree.add({ id: `a${i}`, label: `Worker ${i}`, status: "done", output: Array.from({ length: 100 }, (_, n) => `report line ${n}`).join("\n") });
	const terminal = { rows: 40 };
	const overlay = new AgentOverlay(tree, { terminal, requestRender() {} } as unknown as TUI, THEME, () => {});
	t.after(() => overlay.dispose());
	for (const rows of [40, 24, 8, 4, 2, 1]) {
		terminal.rows = rows;
		const allocation = Math.max(1, Math.min(Math.floor(rows * 0.9), rows - 2));
		const list = overlay.render(60);
		assert.ok(list.length <= allocation, `list ${list.length} exceeds host allocation ${allocation}`);
		assert.match(list.join("\n"), /Worker 0/, "selection survives even when title/chrome must collapse");
	}
	terminal.rows = 24;
	overlay.handleInput("\n");
	for (const rows of [24, 8, 4, 2, 1]) {
		terminal.rows = rows;
		const detail = overlay.render(60);
		assert.ok(detail.length <= Math.max(1, Math.min(Math.floor(rows * 0.9), rows - 2)));
		assert.match(detail.join("\n"), /report line 99/, "latest report remains readable after shrinking");
		if (rows >= 8) assert.match(detail.join("\n"), /back.*F9 close/, "footer is never clipped by host");
	}
	for (const width of [20, 6, 4, 1]) {
		assert.ok(overlay.render(width).every((line) => visibleWidth(line) <= width));
	}
});

test("steering uses native input for paste, grapheme editing, focus and long-line scrolling", (t) => {
	const tree = new AgentTree();
	tree.add({ id: "a", label: "Worker" });
	const sent: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { canSteer: () => true, onSteer: (_id, text) => { sent.push(text); return true; } });
	t.after(() => overlay.dispose());
	// Host focus must reach the active input so its hardware cursor supports IME.
	(overlay as AgentOverlay & { focused: boolean }).focused = true;
	overlay.handleInput("s");
	overlay.handleInput("\x1b[200~hello 👩‍💻\x1b[201~");
	overlay.handleInput("\x7f"); // remove the whole emoji grapheme
	overlay.handleInput("界");
	assert.match(overlay.render(60).join("\n"), new RegExp(CURSOR_MARKER));
	overlay.handleInput("\r");
	assert.deepEqual(sent, ["hello 界"]);
	assert.ok(!overlay.render(60).join("\n").includes(CURSOR_MARKER), "read-only detail never owns the input cursor");
	overlay.handleInput("s");
	overlay.handleInput(`\x1b[200~${"long ".repeat(100)}tail\x1b[201~`);
	const long = overlay.render(40);
	assert.match(long.join("\n"), /tail/, "native input scrolls horizontally to the editing cursor");
	assert.ok(long.length <= 21);
	assert.ok(long.every((line) => visibleWidth(line) <= 40));
	const tiny = overlay.render(10).join("\n");
	assert.ok(tiny.includes(CURSOR_MARKER), "native cursor survives when its ordinary prompt cannot fit");
	assert.match(tiny, /l/, "the end of the actual draft remains visible in a tiny input");
});

test("page keys and navigation use the injected host bindings and rendered list capacity", (t) => {
	const tree = new AgentTree();
	for (let i = 0; i < 80; i++) tree.add({ id: `a${i}`, label: `Worker ${i}`, status: "done" });
	const keybindings = new KeybindingsManager(TUI_KEYBINDINGS, { "tui.select.down": "ctrl+n", "tui.select.pageDown": "ctrl+f", "tui.select.pageUp": "ctrl+b" });
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { keybindings });
	t.after(() => overlay.dispose());
	const before = overlay.render(80);
	const visibleCount = before.filter((line) => /Worker \d+/.test(line)).length;
	overlay.handleInput("\x0e"); // ctrl+n
	assert.match(overlay.render(80).join("\n"), /▸.*Worker 1\D/);
	overlay.handleInput("\x06"); // ctrl+f
	assert.match(overlay.render(80).join("\n"), new RegExp(`▸.*Worker ${visibleCount + 1}\\D`));
	overlay.handleInput("\x02"); // ctrl+b
	assert.match(overlay.render(80).join("\n"), /▸.*Worker 1\D/);
});

test("native steering keeps split-paste Enter/Escape as text and strips pasted terminal controls", (t) => {
	const tree = new AgentTree();
	tree.add({ id: "a", label: "Worker" });
	const sent: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { canSteer: () => true, onSteer: (_id, text) => { sent.push(text); return true; } });
	t.after(() => overlay.dispose());
	overlay.handleInput("s");
	for (const chunk of ["\x1b[200~first", "\r", "\x1b", "]0;hidden\x07 last", "\x1b[20", "1~"]) overlay.handleInput(chunk);
	assert.deepEqual(sent, [], "a pasted Enter never submits the draft");
	const frame = overlay.render(80).join("\n");
	assert.match(frame, /── Steer .*\n.*› first last/, "the draft sits in the titled steering field");
	assert.doesNotMatch(frame, /\x1b\]|\x1b\[|hidden/, "pasted OSC/CSI are absent; native cursor markers remain intentional");
	overlay.handleInput("\r");
	assert.deepEqual(sent, ["first last"]);
	overlay.handleInput("s");
	overlay.handleInput("\x1b[200~safe\x1b]0;hidden\x07\x1b[201~\r");
	assert.deepEqual(sent, ["first last", "safe"], "a submit coalesced after paste also sanitizes before delivery");
});

test("each steering draft discards native input history and an abandoned partial paste", (t) => {
	const tree = new AgentTree();
	tree.add({ id: "a", label: "Alpha" });
	tree.add({ id: "b", label: "Bravo" });
	const sent: string[] = [];
	let alphaLive = true;
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { canSteer: (id) => id !== "a" || alphaLive, onSteer: (id, text) => { sent.push(`${id}:${text}`); return true; } });
	t.after(() => overlay.dispose());
	overlay.handleInput("s");
	overlay.handleInput("\x1b[200~old Alpha draft\x1b[201~");
	overlay.handleInput("\x1b");
	overlay.handleInput("s");
	overlay.handleInput("\x1f"); // ctrl+_ native undo must not restore the cancelled draft
	assert.doesNotMatch(overlay.render(80).join("\n"), /old Alpha draft/);
	overlay.handleInput("\x1b[200~unfinished Alpha paste");
	alphaLive = false;
	tree.remove("a");
	overlay.render(80);
	overlay.handleInput("\n"); // inspect Bravo, re-taking aim after Alpha vanished
	overlay.handleInput("s");
	overlay.handleInput("new Bravo draft");
	overlay.handleInput("\r");
	assert.deepEqual(sent, ["b:new Bravo draft"], "the new target has neither the old paste state nor its text");
});

test("detail page keys move by the actual report viewport and stop at its edges", (t) => {
	const tree = new AgentTree();
	tree.add({ id: "a", label: "Worker", status: "done", output: Array.from({ length: 100 }, (_, n) => `report line ${n}`).join("\n") });
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {});
	t.after(() => overlay.dispose());
	overlay.handleInput("\n");
	const reportCount = overlay.render(80).filter((line) => /report line \d+/.test(line)).length;
	overlay.handleInput("\x1b[5~");
	let view = overlay.render(80).join("\n");
	assert.match(view, new RegExp(`report line ${99 - reportCount}\\D`));
	assert.doesNotMatch(view, /report line 99\D/);
	for (let i = 0; i < 100; i++) overlay.handleInput("\x1b[6~");
	view = overlay.render(80).join("\n");
	assert.match(view, /report line 99\D/);
	assert.doesNotMatch(view, /lines newer/);
});

function openOverlay(tree: AgentTree): AgentOverlay {
	return new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { canSteer: () => true });
}

function type(overlay: AgentOverlay, text: string): void {
	for (const ch of text) overlay.handleInput(ch);
}

test("one list redraw reuses a single tree snapshot for rows, selection and waiting state", (t) => {
	const tree = new AgentTree();
	tree.add({ id: "parent", label: "Council" });
	tree.add({ id: "async:A", parentId: "parent", label: "Worker A", status: "running" });
	tree.add({ id: "async:B", parentId: "parent", label: "Worker B", status: "running" });
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		isWaitingForSupervisor: (id) => id === "async:A",
	});
	t.after(() => overlay.dispose());
	overlay.render(80);
	const snapshots = t.mock.method(tree, "snapshot");
	tree.update("async:B", { detail: "building" });
	const view = overlay.render(80).join("\n");
	assert.equal(snapshots.mock.callCount(), 1, "a frame takes one consistent snapshot, not separate copies for each derived view");
	assert.match(view, /Worker A.*waiting for supervisor/);
	assert.match(view, /Worker B.*building/);
	assert.match(view, /▸.*Worker A/, "leaf selection stays on the same worker");
});

/**
 * Count text sent through the real sanitizer/wrapper, without replacing their behavior.
 * Absolute CPU or wall-time limits vary with CI hardware; this work budget catches a
 * whole-buffer rebuild on each tick regardless of runner speed. Keep the private-method
 * instrumentation here so production does not need a test-only performance hook.
 */
function observeRenderWork(t: TestContext, overlay: AgentOverlay): { settledChars: number; wrappedChars: number } {
	const renderer = overlay as unknown as {
		settledRows(chunk: string, width: number): string[];
		wrapRows(text: string, width: number): string[];
	};
	const work = { settledChars: 0, wrappedChars: 0 };
	const settledRows = renderer.settledRows;
	const wrapRows = renderer.wrapRows;
	t.mock.method(renderer, "settledRows", function (chunk: string, width: number): string[] {
		work.settledChars += chunk.length;
		return settledRows.call(renderer, chunk, width);
	});
	t.mock.method(renderer, "wrapRows", function (text: string, width: number): string[] {
		work.wrappedChars += text.length;
		return wrapRows.call(renderer, text, width);
	});
	return work;
}

function assertLinearRenderWork(work: { settledChars: number; wrappedChars: number }, reportLength: number): void {
	// Allow bounded reprocessing at an incomplete escape sequence, but not the ~200x
	// amplification from reprocessing all accumulated output over these 400 ticks.
	assert.ok(work.settledChars <= reportLength * 2, `sanitizing settled lines processed ${work.settledChars} chars for a ${reportLength}-char report`);
	assert.ok(work.wrappedChars <= reportLength * 2, `wrapping processed ${work.wrappedChars} chars for a ${reportLength}-char report`);
}

test("F9 closes the list, group, detail, and steering views without actions and allows a fresh reopen", () => {
	const tree = new AgentTree();
	tree.add({ id: "batch", label: "Batch" });
	tree.add({ id: "worker", parentId: "batch", label: "Worker", status: "running" });
	tree.add({ id: "worker-2", parentId: "batch", label: "Worker 2", status: "running" });
	const stopped: string[] = [];
	const steered: string[] = [];
	let closes = 0;
	const actions: AgentOverlayActions = {
		canSteer: () => true,
		onStop: (id) => { stopped.push(id); return true; },
		onSteer: (id, text) => { steered.push(`${id}:${text}`); return true; },
	};
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => closes++, actions);
	const f9 = "\u001b[20~"; // Pi TUI's current xterm F9 sequence.
	const pressAndClose = (): void => { overlay.handleInput(f9); };

	overlay.handleInput("X"); // arm the bulk-stop confirmation
	pressAndClose(); // F9 must close, not confirm the armed X action
	assert.equal(closes, 1, "F9 closes from the list");
	const groupView = new AgentOverlay(tree, TUI_STUB, THEME, () => closes++, actions);
	groupView.handleInput("k"); // the default cursor prefers the first worker; move to Batch
	groupView.handleInput("\n"); // open Batch overview
	assert.match(groupView.render(120).join("\n"), /Group overview · Batch/, "exercise the actual group view before closing");
	groupView.handleInput(f9);
	assert.equal(closes, 2, "F9 closes from a group overview");
	const detailView = new AgentOverlay(tree, TUI_STUB, THEME, () => closes++, actions);
	detailView.handleInput("\n"); // default cursor opens the first worker
	assert.match(detailView.render(120).join("\n"), /esc back.*↑↓ scroll/, "exercise worker detail before closing");
	detailView.handleInput(f9);
	assert.equal(closes, 3, "F9 closes from worker detail");
	const steeringView = new AgentOverlay(tree, TUI_STUB, THEME, () => closes++, actions);
	steeringView.handleInput("s");
	for (const ch of "unsent draft") steeringView.handleInput(ch);
	assert.match(steeringView.render(120).join("\n"), /── Steer .*\n.*› unsent draft/, "exercise the real steering composer before closing");
	steeringView.handleInput(f9);
	assert.equal(closes, 4, "F9 closes while steering");
	assert.deepEqual(stopped, [], "closing must not stop any agent (including the X action)");
	assert.deepEqual(steered, [], "closing must discard rather than submit the steering draft");

	const reopened = new AgentOverlay(tree, TUI_STUB, THEME, () => closes++, actions);
	reopened.handleInput("\n");
	assert.match(reopened.render(80).join("\n"), /Worker/, "a fresh overlay can open and render normally");
	reopened.handleInput(f9);
	assert.equal(closes, 5, "the reopened overlay also closes with F9");
	for (const view of [overlay, groupView, detailView, steeringView, reopened]) view.dispose();
});

test("a half-typed steer does not follow the user to another agent when the drilled agent vanishes", () => {
	const tree = new AgentTree();
	tree.add({ id: "async:A", label: "A" });
	tree.add({ id: "async:B", label: "B" });
	const overlay = openOverlay(tree);
	overlay.handleInput("\n"); // drill into A
	overlay.handleInput("s");
	type(overlay, "focus on /api");
	tree.remove("async:A"); // the async run completes and its node is removed mid-compose
	overlay.handleInput("\n"); // drill into B from the list
	const text = overlay.render(80).join("\n");
	assert.ok(text.includes("B"), "the overlay shows agent B's detail view");
	assert.ok(!text.includes("steer ▸"), "no compose line re-opens on a different agent");
	overlay.dispose();
});

test("re-opening the steer compose starts from an empty buffer", () => {
	const tree = new AgentTree();
	tree.add({ id: "async:A", label: "A" });
	let steerable = true;
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { canSteer: () => steerable });
	overlay.handleInput("\n");
	overlay.handleInput("s");
	type(overlay, "stale text");
	steerable = false; // the steer handle goes away mid-compose → the compose line closes
	tree.update("async:A", { detail: "thinking" }); // a live refresh re-renders the detail view
	steerable = true;
	overlay.handleInput("s");
	const text = overlay.render(80).join("\n");
	assert.match(text, /── Steer .*\n.*› /, "the compose field re-opens");
	assert.ok(!text.includes("stale text"), "the previous half-typed message is gone");
	overlay.dispose();
});

test("agent detail treats child terminal escape sequences as visible data, not terminal control", () => {
	const tree = new AgentTree();
	tree.add({ id: "async:A", label: "A", output: "SAFE\u001b[2J\u001b[31mRED\u001b[0m\u0000\nnext" });
	const overlay = openOverlay(tree);
	overlay.handleInput("\n");
	const text = overlay.render(80).join("\n");
	assert.doesNotMatch(text, /\u001b|\u0000/);
	assert.match(text, /SAFERED/);
	assert.match(text, /next/);
	overlay.dispose();
});

test("list selection follows the chosen agent when an earlier sibling is pruned", () => {
	const tree = new AgentTree();
	tree.add({ id: "a", label: "alpha" });
	tree.add({ id: "b", label: "bravo" });
	tree.add({ id: "c", label: "charlie" });
	const stopped: string[] = [];
	const steered: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
		onSteer: (id, text) => {
			steered.push(`${id}:${text}`);
			return true;
		},
		canSteer: () => true,
	});
	overlay.handleInput("j"); // aim at bravo
	tree.remove("a"); // alpha settles and its node is pruned under the user
	assert.match(overlay.render(80).join("\n"), /▸ ⏳ bravo/, "the selection marker stays on bravo");
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["b"], "x must stop the agent the user aimed at");
	overlay.handleInput("s");
	type(overlay, "kill it");
	overlay.handleInput("\n");
	assert.deepEqual(steered, ["b:kill it"], "s must steer the agent the user aimed at");
	overlay.dispose();
});

test("a stop aimed at an agent that settles first re-anchors and refuses, instead of stopping another", () => {
	// The contract for the destructive keys: a keystroke can always be in flight while its target
	// settles, and stopping an agent cannot be undone. So when the aimed-at agent is the one that
	// vanishes, the selection re-anchors *visibly* (the ▸ marker moves) and this keypress does
	// nothing; the next one — aimed at what the user can now see — acts. Silently retargeting
	// would abort an agent the user never chose, which is the failure mode that matters here.
	const tree = new AgentTree();
	tree.add({ id: "a", label: "alpha" });
	tree.add({ id: "b", label: "bravo" });
	tree.add({ id: "c", label: "charlie" });
	const stopped: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
	});
	overlay.handleInput("j"); // aim at bravo
	tree.remove("b"); // the aimed-at agent is the one that vanishes
	assert.match(overlay.render(80).join("\n"), /▸ ⏳ alpha/, "the marker visibly falls back to the top");
	overlay.handleInput("x");
	assert.deepEqual(stopped, [], "the keypress aimed at bravo must not abort alpha");
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["a"], "a second press stops the agent the marker now shows");
	overlay.dispose();
});

test("a temporary empty list cannot transfer a stop to a newly armed monitor", (t) => {
	const tree = new AgentTree();
	tree.add({ id: "worker", label: "worker" });
	const stopped: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		onStop: (id) => { stopped.push(id); return true; },
	});
	t.after(() => overlay.dispose());
	tree.remove("worker");
	assert.match(overlay.render(80).join("\n"), /no agents running/);
	overlay.handleInput("x"); // no visible row can receive or confirm a directed action
	tree.add({ id: "monitor:job", kind: "monitor", label: "long-running job" });
	overlay.handleInput("x");
	assert.deepEqual(stopped, [], "the first press on the new target only shows the changed selection");
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["monitor:job"]);
});

test("a steer aimed at an agent that settles first is refused the same way", () => {
	const tree = new AgentTree();
	tree.add({ id: "a", label: "alpha" });
	tree.add({ id: "b", label: "bravo" });
	const steered: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		onSteer: (id, text) => {
			steered.push(`${id}:${text}`);
			return true;
		},
		canSteer: () => true,
	});
	overlay.handleInput("j"); // aim at bravo
	tree.remove("b");
	overlay.handleInput("s");
	assert.doesNotMatch(overlay.render(80).join("\n"), /steer ▸/, "no compose opens on an agent the user did not aim at");
	overlay.handleInput("s"); // deliberate, on the re-anchored selection
	type(overlay, "carry on");
	overlay.handleInput("\n");
	assert.deepEqual(steered, ["a:carry on"]);
	overlay.dispose();
});

test("moving the marker after a lost aim re-arms the directed keys at once", () => {
	// The refusal costs one keystroke, and only while the user has not yet re-aimed: a deliberate
	// ↑↓ (or drilling in) IS taking aim, so the next `x` must act rather than be swallowed again.
	const tree = new AgentTree();
	tree.add({ id: "a", label: "alpha" });
	tree.add({ id: "b", label: "bravo" });
	tree.add({ id: "c", label: "charlie" });
	const stopped: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
		canSteer: () => true,
	});
	overlay.handleInput("j"); // aim at bravo
	tree.remove("b"); // aim lost — the marker falls back to alpha
	overlay.handleInput("j"); // and the user aims again, at charlie
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["c"], "the re-aimed stop is not swallowed");
	overlay.dispose();
});

test("drilling into a row after a lost aim re-arms the directed keys too", () => {
	const tree = new AgentTree();
	tree.add({ id: "a", label: "alpha" });
	tree.add({ id: "b", label: "bravo" });
	const stopped: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
		canSteer: () => true,
	});
	overlay.handleInput("j"); // aim at bravo
	tree.remove("b"); // aim lost — the marker falls back to alpha
	overlay.handleInput("\n"); // read alpha's output, then esc back out to the list
	overlay.handleInput("");
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["a"], "the stop aimed at the row the user just read is not swallowed");
	overlay.dispose();
});

test("a stop typed at a drilled-in agent that finishes first does not fall through to the list", () => {
	// Backing out of the detail view is the same lost aim: the agent under the cursor is gone and
	// the list underneath is a different target.
	const tree = new AgentTree();
	tree.add({ id: "a", label: "alpha" });
	tree.add({ id: "b", label: "bravo" });
	const stopped: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
		canSteer: () => true,
	});
	overlay.handleInput("j"); // aim at bravo
	overlay.handleInput("\n"); // drill into it
	tree.remove("b"); // it settles while the user is reading its output
	overlay.handleInput("x");
	assert.deepEqual(stopped, [], "the stop meant for bravo must not land on alpha");
	overlay.dispose();
});

test("a drilled-in agent that streams a long report does not cost the render loop the whole buffer per tick", (t) => {
	const tree = new AgentTree();
	tree.add({ id: "a", label: "alpha" });
	const overlay = openOverlay(tree);
	t.after(() => overlay.dispose());
	overlay.handleInput("\n"); // drill in — the detail view sanitizes and wraps the output
	const work = observeRenderWork(t, overlay);
	const chunk = `${"lorem ipsum dolor sit amet ".repeat(38)}\n`;
	let buffer = "";
	for (let tick = 0; tick < 400; tick++) {
		buffer += chunk;
		tree.update("a", { output: buffer }); // a progress snapshot carries the whole buffer
	}
	const rendered = overlay.render(80).join("\n");
	assert.ok(rendered.includes("lorem ipsum"), "the streamed report is still displayed");
	assertLinearRenderWork(work, buffer.length);
});

test("coalesces tree changes until the host paints the overlay", () => {
	const tree = new AgentTree();
	let requests = 0;
	const tui = { requestRender: () => requests++ } as unknown as TUI;
	tree.add({ id: "a", label: "alpha" });
	const overlay = new AgentOverlay(tree, tui, THEME, () => {});
	tree.update("a", { detail: "first" });
	tree.update("a", { detail: "second" });
	assert.equal(requests, 1, "one pending host frame should absorb a burst of tree updates");
	assert.match(overlay.render(80).join("\n"), /second/, "the paint uses the newest tree state");
	tree.update("a", { detail: "third" });
	assert.equal(requests, 2, "a new burst after paint requests a new frame");
	overlay.dispose();
});

test("a report that carries ANSI colour is still rendered incrementally", (t) => {
	// Agents colour their output, and an untrusted child can emit one ESC on purpose. If a
	// single escape anywhere in the settled text disables the row cache, the whole-buffer
	// re-wrap — and the render-loop stall it causes — is back for the normal case.
	const tree = new AgentTree();
	tree.add({ id: "a", label: "alpha" });
	const overlay = openOverlay(tree);
	t.after(() => overlay.dispose());
	overlay.handleInput("\n");
	const work = observeRenderWork(t, overlay);
	const chunk = `[32m${"lorem ipsum dolor sit amet ".repeat(38)}[0m\n`;
	let buffer = "";
	for (let tick = 0; tick < 400; tick++) {
		buffer += chunk;
		tree.update("a", { output: buffer });
	}
	const rendered = overlay.render(80).join("\n");
	assert.ok(rendered.includes("lorem ipsum"), "the streamed report is still displayed");
	assert.doesNotMatch(rendered, //, "and the colour codes are still stripped");
	assertLinearRenderWork(work, buffer.length);
});

test("a coloured report streamed one chunk at a time renders what the whole report renders", () => {
	// Reuse across an ESC is only sound where the split is not inside a sequence, so the
	// incremental rows must stay byte-identical to the whole-buffer rows.
	const report = [
		"[32mgreen line[0m",
		"plain",
		"[1;31mred [4munderline[0m done",
		"]0;titleafter an osc",
		"a]0;spanning\nthe breakb",
		"[38;5;208mtruecolor-ish[0m",
		"trailing without a newline",
	].join("\n");
	const whole = new AgentTree();
	whole.add({ id: "a", label: "A", output: report });
	const wholeOverlay = openOverlay(whole);
	wholeOverlay.handleInput("\n");
	const expected = wholeOverlay.render(80).join("\n");
	wholeOverlay.dispose();

	const streamed = new AgentTree();
	streamed.add({ id: "a", label: "A" });
	const streamedOverlay = openOverlay(streamed);
	streamedOverlay.handleInput("\n");
	for (let end = 1; end <= report.length; end++) streamed.update("a", { output: report.slice(0, end) });
	assert.equal(streamedOverlay.render(80).join("\n"), expected);
	assert.doesNotMatch(expected, /|title|spanning/);
	streamedOverlay.dispose();
});

test("agent list clamps hostile label and detail metadata", () => {
	const tree = new AgentTree();
	tree.add({ id: "async:huge", label: "L".repeat(500), detail: "D".repeat(500) });
	const overlay = openOverlay(tree);
	const text = overlay.render(80).join("\n");
	assert.ok(text.length < 1000, `overlay list was not bounded: ${text.length}`);
	assert.match(text, /…/);
	overlay.dispose();
});

test("a report streamed one chunk at a time renders exactly what the same report delivered whole renders", () => {
	// The detail view reuses the rows it already wrapped, so a control sequence that spans
	// a line break must still be erased as one sequence rather than half at a time.
	const report = "alpha\r\nbeta\n\n  gamma \u001b[31mred\u001b[0m\nzeta\u0000\na\u001b]0;multi\nline\u0007b\ntail without a newline";
	const whole = new AgentTree();
	whole.add({ id: "a", label: "A", output: report });
	const wholeOverlay = openOverlay(whole);
	wholeOverlay.handleInput("\n");
	const expected = wholeOverlay.render(80).join("\n");
	wholeOverlay.dispose();

	const streamed = new AgentTree();
	streamed.add({ id: "a", label: "A" });
	const streamedOverlay = openOverlay(streamed);
	streamedOverlay.handleInput("\n");
	for (let end = 1; end <= report.length; end++) streamed.update("a", { output: report.slice(0, end) });
	assert.equal(streamedOverlay.render(80).join("\n"), expected);
	assert.doesNotMatch(expected, /\u001b|\u0000|multi/);
	streamedOverlay.dispose();
});

test("the incremental detail render survives arbitrary interleavings of escapes and line breaks", () => {
	// The seam between reused and freshly-wrapped rows must never fall inside a control
	// sequence. Deterministic fuzz: build escape-heavy reports, stream each one byte by
	// byte, and require the frame to stay identical to the same report delivered whole.
	let seed = 0x2f6e2b1;
	const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
	const tokens = [
		"alpha", "beta gamma", " ", "\n", "\r\n", "\r", "\n\n", "x".repeat(30),
		"\u001b[32m", "\u001b[0m", "\u001b[1;31m", "\u001b[38;5;208m", "\u001b[", "\u001b[0", "\u001b[0;",
		"\u001b]0;title\u0007", "\u001b]2;t\u001b\\", "\u001b]0;open", "\u001b]", "\u001b", "\u001bA", "\u001b\\",
		"\u0007", "\u0000", "\u007f",
	];
	for (let round = 0; round < 250; round++) {
		let report = "";
		for (let i = 4 + Math.floor(rnd() * 22); i > 0; i--) report += tokens[Math.floor(rnd() * tokens.length)] ?? "";

		const whole = new AgentTree();
		whole.add({ id: "a", label: "A", output: report });
		const wholeOverlay = openOverlay(whole);
		wholeOverlay.handleInput("\n");
		const expected = wholeOverlay.render(60).join("\n");
		wholeOverlay.dispose();

		const streamed = new AgentTree();
		streamed.add({ id: "a", label: "A" });
		const streamedOverlay = openOverlay(streamed);
		streamedOverlay.handleInput("\n");
		for (let end = 1; end <= report.length; end++) streamed.update("a", { output: report.slice(0, end) });
		const got = streamedOverlay.render(60).join("\n");
		streamedOverlay.dispose();
		assert.equal(got, expected, `round ${round} diverged on ${JSON.stringify(report)}`);
	}
});

test("an unterminated control sequence cannot stall the detail render either", (t) => {
	// A child that opens `ESC ]` and never terminates it used to hold the seam open for
	// the rest of the run, so every progress tick paid for the whole buffer again — and
	// `x` (stop), the user's way out of a misbehaving agent, queued behind that rebuild.
	const tree = new AgentTree();
	tree.add({ id: "a", label: "alpha" });
	const overlay = openOverlay(tree);
	t.after(() => overlay.dispose());
	overlay.handleInput("\n");
	const work = observeRenderWork(t, overlay);
	const chunk = `${"lorem ipsum dolor sit amet ".repeat(38)}\n`;
	let buffer = "\u001b]0;never-terminated\n";
	for (let tick = 0; tick < 400; tick++) {
		buffer += chunk;
		tree.update("a", { output: buffer });
	}
	const rendered = overlay.render(80).join("\n");
	assert.ok(rendered.includes("lorem ipsum"), "the report is still displayed");
	assert.doesNotMatch(rendered, /\u001b/, "and the dangling introducer is still stripped");
	assertLinearRenderWork(work, buffer.length);
});

test("the list hint offers x stop only when the aimed agent is stoppable", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "alpha" });
	const stoppable = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { canStop: () => true });
	assert.match(stoppable.render(80).join("\n"), /x stop/);
	stoppable.dispose();
	const frozen = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { canStop: () => false });
	assert.doesNotMatch(frozen.render(80).join("\n"), /x stop/);
	frozen.dispose();
});

test("a refused stop shows a notice instead of silently doing nothing, cleared by the next key", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "alpha" });
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { onStop: () => false, canStop: () => false });
	overlay.handleInput("x");
	assert.match(overlay.render(80).join("\n"), /nothing to stop for alpha/);
	overlay.handleInput("j");
	assert.doesNotMatch(overlay.render(80).join("\n"), /nothing to stop/);
	overlay.dispose();
});

test("an unhandled key that clears a notice still repaints, so a stale notice does not linger", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "alpha" });
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { onStop: () => false, canStop: () => false });
	overlay.handleInput("x"); // refused stop → notice shown
	assert.match(overlay.render(80).join("\n"), /nothing to stop for alpha/);
	overlay.handleInput("q"); // unhandled in the list view — no branch matches
	assert.doesNotMatch(overlay.render(80).join("\n"), /nothing to stop/, "the field was cleared, so the repaint must not still carry the old text");
	overlay.dispose();
});

test("rows show elapsed time and the stall badge from the injected clock", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "alpha", detail: "12k tok" });
	tree.add({ id: "b", label: "bravo" });
	tree.update("a", { lastAdvanceAt: 100_000 });
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { stallMs: 90_000, now: () => 130_000 });
	const text = overlay.render(100).join("\n");
	assert.match(text, /alpha.*12k tok · 2m 10s/);
	assert.match(text, /bravo.*⚠ stalled 2m 10s/);
	overlay.dispose();
});

test("the overlay ticks while an agent runs and releases its timer on dispose", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "alpha" });
	let now = 0;
	let renders = 0;
	const tui = { requestRender: () => renders++ } as unknown as TUI;
	const overlay = new AgentOverlay(tree, tui, THEME, () => {}, { now: () => now });
	const before = renders;
	now = 2_000;
	t.mock.timers.tick(2_000);
	overlay.render(80); // the host clears the coalescing guard when it paints
	t.mock.timers.tick(1_000);
	overlay.render(80);
	assert.ok(renders >= before + 2, "two ticks with a paint between them → two re-renders");
	assert.match(overlay.render(80).join("\n"), /alpha  2s/);
	overlay.dispose();
	const after = renders;
	t.mock.timers.tick(5_000);
	assert.equal(renders, after, "no ticks after dispose");
});

test("a refused stop in the detail view shows the notice too, not just the list", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "alpha" });
	const stopped: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
		canStop: () => false,
	});
	overlay.handleInput("\n"); // drill into alpha
	overlay.handleInput("x");
	assert.match(overlay.render(80).join("\n"), /nothing to stop for alpha/);
	assert.deepEqual(stopped, [], "onStop must not be invoked once canStop has already refused");
	overlay.handleInput("j");
	assert.doesNotMatch(overlay.render(80).join("\n"), /nothing to stop/, "cleared by the next key, same as the list");
	overlay.dispose();
});

test("close stops the clock once even though the host also calls dispose", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "alpha" });
	let done = 0;
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => done++, {});
	overlay.handleInput("\x1b"); // esc → close
	overlay.dispose();
	assert.equal(done, 1);
	assert.equal(overlay.clockRunning, false);
});

test("composeAgentRow keeps a long label + long detail + a stalled clock within the frame, and never truncates the clock", () => {
	const node: AgentNode = {
		id: "a",
		label: "L".repeat(200),
		parentId: undefined,
		status: "running",
		detail: "D".repeat(200),
		startedAt: 0,
		lastAdvanceAt: 0,
	};
	const wide = composeAgentRow({ node, depth: 0, selected: true, inner: 56, now: 1_000_000, stallMs: 1, theme: THEME });
	assert.ok(visibleWidth(wide) <= 56, `row exceeds inner=56 (${visibleWidth(wide)}): ${JSON.stringify(wide)}`);
	assert.match(wide, /⚠ stalled \d+m( \d+s)?$/, "the stall badge survives intact — a tight budget must eat the label/detail, not the clock");

	const narrow = composeAgentRow({ node, depth: 0, selected: true, inner: 30, now: 1_000_000, stallMs: 1, theme: THEME });
	assert.ok(visibleWidth(narrow) <= 30, `row exceeds inner=30 (${visibleWidth(narrow)}): ${JSON.stringify(narrow)}`);
});

test("F9 row shows authoritative waiting state instead of a stall badge", () => {
	const node: AgentNode = { id: "a", label: "alpha", parentId: undefined, status: "running", detail: undefined, startedAt: 0, lastAdvanceAt: 0 };
	const waiting = composeAgentRow({ node, depth: 0, selected: false, inner: 56, now: 100_000, stallMs: 90_000, waitingForSupervisor: true, theme: THEME });
	assert.match(waiting, /waiting for supervisor/);
	assert.doesNotMatch(waiting, /stalled/);
	const settled = composeAgentRow({ node: { ...node, status: "done" }, depth: 0, selected: false, inner: 56, now: 100_000, stallMs: 90_000, waitingForSupervisor: true, theme: THEME });
	assert.doesNotMatch(settled, /waiting for supervisor/);
});

test("composeAgentRow leaves an ordinary row untruncated", () => {
	const node: AgentNode = {
		id: "b",
		label: "L".repeat(40),
		parentId: undefined,
		status: "running",
		detail: undefined,
		startedAt: 0,
		lastAdvanceAt: 0,
	};
	// now - startedAt = 75s, well short of the 90s stall threshold: an ordinary elapsed badge.
	const row = composeAgentRow({ node, depth: 0, selected: false, inner: 56, now: 75_000, stallMs: 90_000, theme: THEME });
	assert.ok(visibleWidth(row) <= 56, `row exceeds inner=56 (${visibleWidth(row)}): ${JSON.stringify(row)}`);
	assert.ok(row.includes("L"), "the label still renders");
	assert.ok(row.endsWith("1m 15s"), "the elapsed badge renders untruncated at the end of the row");
});

test("F9 list shows the failed worker cause before narrowing the row and keeps raw detail available", (t) => {
	const detail = `[operator · zai/glm-5.4 +dyn(skills)] Provider API error: ${JSON.stringify({ detail: "Connection reset by peer." })}`;
	const node: AgentNode = { id: "oak", label: "Oak", kind: "subagent", agent: "operator", parentId: undefined, status: "failed", detail };
	const row = composeAgentRow({ node, depth: 0, selected: false, inner: 45, now: 0, stallMs: 0, theme: THEME });
	assert.match(row, /Oak {2}Connection rese…$/);
	assert.ok(visibleWidth(row) <= 45);

	const tree = new AgentTree();
	tree.add({ id: node.id, label: node.label, status: node.status, detail });
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {});
	t.after(() => overlay.dispose());
	overlay.handleInput("\n");
	assert.match(overlay.render(120).join("\n"), /\[operator · zai\/glm-5\.4 \+dyn\(skills\)\] Provider API error/);
});

function stopAllOverlay(tree: AgentTree, stopped: string[], canStop?: (id: string) => boolean): AgentOverlay {
	return new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
		...(canStop ? { canStop } : {}),
	});
}

test("encoded F9 controls distinguish two deliberate Shift-X presses from stops, repeats and releases", (t) => {
	const tree = new AgentTree(() => 0);
	for (const id of ["a", "b"]) tree.add({ id, label: id });
	const stopped: string[] = [];
	const overlay = stopAllOverlay(tree, stopped);
	t.after(() => overlay.dispose());
	overlay.handleInput("\x1b[27;1;106~"); // xterm j selects b
	for (const key of ["\x1b[120;5u", "\x1b[27;3;120~", "\x1b[120;1:2u", "\x1b[120;1:3u", "\x1b[200~X\x1b[201~"]) overlay.handleInput(key);
	assert.deepEqual(stopped, []);
	overlay.handleInput("\x1b[120u");
	assert.deepEqual(stopped.splice(0), ["b"]);
	overlay.handleInput("\x1b[120;2u"); // Kitty omits the optional shifted codepoint
	assert.match(overlay.render(80).join("\n"), /press X again/);
	overlay.handleInput("\x1b[120:88;2:2u");
	overlay.handleInput("\x1b[120:88;2:3u");
	assert.deepEqual(stopped, []);
	overlay.handleInput("\x1b[27;2;88~"); // distinct xterm Shift-X press
	assert.deepEqual(stopped, ["a", "b"]);
});

test("X asks for confirmation, then stops every running agent at once", () => {
	const tree = new AgentTree(() => 0);
	for (const id of ["a", "b", "c"]) tree.add({ id, label: id });
	const stopped: string[] = [];
	const overlay = stopAllOverlay(tree, stopped);
	assert.match(overlay.render(80).join("\n"), /X stop all \(3\)/, "the hint advertises the group stop with its size");
	overlay.handleInput("X");
	assert.deepEqual(stopped, [], "the first press only arms");
	assert.match(overlay.render(80).join("\n"), /press X again to stop 3 running agents/);
	overlay.handleInput("X");
	assert.deepEqual(stopped, ["a", "b", "c"]);
	assert.match(overlay.render(80).join("\n"), /stop requested for 3 agents; queued or later stages may still start/);
	overlay.dispose();
});

test("any other key disarms X, so a stale confirmation cannot stop a group later", () => {
	const tree = new AgentTree(() => 0);
	for (const id of ["a", "b"]) tree.add({ id, label: id });
	const stopped: string[] = [];
	const overlay = stopAllOverlay(tree, stopped);
	overlay.handleInput("X");
	overlay.handleInput("j");
	overlay.handleInput("X");
	assert.deepEqual(stopped, [], "the second X after an intervening key arms again instead of stopping");
	assert.match(overlay.render(80).join("\n"), /press X again to stop 2 running agents/);
	overlay.dispose();
});

test("X re-arms when the set of running agents changed since the confirmation prompt", () => {
	const tree = new AgentTree(() => 0);
	for (const id of ["a", "b"]) tree.add({ id, label: id });
	const stopped: string[] = [];
	const overlay = stopAllOverlay(tree, stopped);
	overlay.handleInput("X");
	tree.add({ id: "c", label: "c" }); // the user confirms something they have not seen
	overlay.handleInput("X");
	assert.deepEqual(stopped, [], "a changed set is re-confirmed, never stopped on the stale prompt");
	assert.match(overlay.render(80).join("\n"), /press X again to stop 3 running agents/);
	overlay.handleInput("X");
	assert.deepEqual(stopped, ["a", "b", "c"]);
	overlay.dispose();
});

test("X is offered only for two or more stoppable agents, and counts nothing it cannot stop", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "a" });
	const stopped: string[] = [];
	const single = stopAllOverlay(tree, stopped);
	assert.doesNotMatch(single.render(80).join("\n"), /X stop all/);
	single.handleInput("X");
	single.handleInput("X");
	assert.deepEqual(stopped, [], "one agent is what plain x is for");
	single.dispose();

	tree.add({ id: "b", label: "b" });
	tree.add({ id: "c", label: "c" });
	const partial = stopAllOverlay(tree, stopped, (id) => id !== "c");
	assert.match(partial.render(80).join("\n"), /X stop all \(2\)/, "an agent without a live stop handle is not counted");
	partial.handleInput("X");
	partial.handleInput("X");
	assert.deepEqual(stopped, ["a", "b"]);
	partial.dispose();
});

test("X stop-all includes delegate children whether the batch is open or collapsed", () => {
	for (const collapsed of [false, true]) {
		const tree = new AgentTree(() => 0);
		tree.add({ id: "batch", label: "delegate", kind: "delegate" });
		tree.add({ id: "a", parentId: "batch", label: "a", kind: "subagent" });
		tree.add({ id: "b", parentId: "batch", label: "b", kind: "subagent" });
		tree.add({ id: "c", label: "c" });
		tree.add({ id: "d", label: "d" });
		const stopped: string[] = [];
		const collapsedGroups = new Set(collapsed ? ["batch"] : []);
		const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
			collapsedGroups,
			canStop: (id) => ["a", "b", "c", "d"].includes(id),
			onStop: (id) => { stopped.push(id); return true; },
		});
		const view = overlay.render(120).join("\n");
		assert.match(view, /X stop all \(4\)/, `${collapsed ? "collapsed" : "open"} batch reports all four workers`);
		if (collapsed) assert.doesNotMatch(view, /first worker|second worker/, "folding remains a presentation choice");
		overlay.handleInput("X");
		assert.match(overlay.render(120).join("\n"), /press X again to stop 4 running agents/);
		overlay.handleInput("X");
		assert.deepEqual(stopped, ["a", "b", "c", "d"], "bulk stop uses the complete runtime target set");
		overlay.dispose();
	}
});

test("X stop-all includes descendants through nested collapsed delegate groups", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "outer", label: "outer batch", kind: "delegate" });
	tree.add({ id: "inner", parentId: "outer", label: "inner batch", kind: "delegate" });
	tree.add({ id: "a", parentId: "inner", label: "a", kind: "subagent" });
	tree.add({ id: "b", parentId: "inner", label: "b", kind: "subagent" });
	tree.add({ id: "c", label: "c" });
	tree.add({ id: "d", label: "d" });
	const stopped: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		collapsedGroups: new Set(["outer", "inner"]),
		canStop: (id) => ["a", "b", "c", "d"].includes(id),
		onStop: (id) => { stopped.push(id); return true; },
	});
	assert.match(overlay.render(120).join("\n"), /X stop all \(4\)/);
	overlay.handleInput("X");
	overlay.handleInput("X");
	assert.deepEqual(stopped, ["a", "b", "c", "d"]);
	overlay.dispose();
});

test("collapsed resource groups, local activity and peers never enter X stop-all", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "a" });
	tree.add({ id: "b", label: "b" });
	tree.add(MONITOR_ROW);
	tree.add(TIMER_ROW);
	tree.add({ id: "script:1", label: "script", kind: "script" });
	tree.add({ id: "mind:1", label: "activity", kind: "activity" });
	const stopped: string[] = [];
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		collapsedGroups: new Set(["ui:resources:monitor", "ui:resources:timer", "ui:resources:script", "ui:resources:peers"]),
		peerSnapshot: () => [{ key: "peer-1", name: "peer", status: "online" }],
		canStop: () => true,
		onStop: (id) => { stopped.push(id); return true; },
	});
	assert.match(overlay.render(120).join("\n"), /X stop all \(2\)/);
	overlay.handleInput("X");
	overlay.handleInput("X");
	assert.deepEqual(stopped, ["a", "b"], "only the two actual agent leaves are in the bulk target set");
	overlay.dispose();
});

test("X confirmation target identity ignores folds but re-arms when runtime stoppability changes", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "batch", label: "delegate", kind: "delegate" });
	tree.add({ id: "a", parentId: "batch", label: "a", kind: "subagent" });
	tree.add({ id: "b", parentId: "batch", label: "b", kind: "subagent" });
	const stopped: string[] = [];
	const collapsedGroups = new Set(["batch"]);
	const overlay = new AgentOverlay(tree, TUI_STUB, THEME, () => {}, {
		collapsedGroups,
		canStop: (id) => ["a", "b", "c"].includes(id),
		onStop: (id) => { stopped.push(id); return true; },
	});
	assert.match(overlay.render(120).join("\n"), /X stop all \(2\)/);
	overlay.handleInput("X");
	collapsedGroups.clear(); // folding changes the navigation projection, not the target set
	assert.match(overlay.render(120).join("\n"), /X stop all \(2\)/);
	tree.add({ id: "c", label: "c" }); // an actual stoppable runtime leaf changes the set
	overlay.handleInput("X");
	assert.deepEqual(stopped, [], "a changed runtime set cannot use the old confirmation");
	assert.match(overlay.render(120).join("\n"), /press X again to stop 3 running agents/);
	overlay.handleInput("X");
	assert.deepEqual(stopped, ["a", "b", "c"]);
	overlay.dispose();
});

test("a run root that carries its own stop is a selectable row: x ends the whole run, not one leg", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "async:run-1", label: "council magi", kind: "council" });
	tree.add({ id: "async:run-1/phase", label: "a phase container", parentId: "async:run-1", kind: "delegate" });
	tree.add({ id: "async:run-1/phase/melchior", label: "melchior", parentId: "async:run-1/phase" });
	tree.add({ id: "async:run-1/casper", label: "casper", parentId: "async:run-1" });
	const stopped: string[] = [];
	const overlay = stopAllOverlay(tree, stopped, (id) => id === "async:run-1" || id.endsWith("melchior"));
	const view = overlay.render(80).join("\n");
	assert.match(view, /▸.*council magi/, "the root is the first selectable row");
	assert.doesNotMatch(view, /▸.*a phase container/);
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["async:run-1"], "the root's own stop ends the whole run");
	overlay.handleInput("j");
	assert.match(overlay.render(80).join("\n"), /▸.*a phase container/, "a phase can be inspected without gaining a stop handle");
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["async:run-1"], "inspection does not grant controls to the phase");
	overlay.handleInput("j");
	assert.match(overlay.render(80).join("\n"), /▸.*melchior/);
	overlay.dispose();
});

// --- Wake-source rows (monitor / timer): beside the agents in the same tree ---------------------

const MONITOR_ROW: AddNodeInput = {
	id: "monitor:monitor-2",
	label: "qualify batch1",
	kind: "monitor",
	detail: "monitor-2 · exit",
	startedAt: 0,
	dueAt: 7_200_000,
};
const TIMER_ROW: AddNodeInput = {
	id: "timer:timer-1",
	label: "status review",
	kind: "timer",
	detail: "timer-1",
	startedAt: 0,
	dueAt: 2_952_000,
};

/** An overlay over `tree` with a fixed clock and the production stall threshold. */
function wakeOverlay(tree: AgentTree, actions: AgentOverlayActions = {}, now = 0): AgentOverlay {
	return new AgentOverlay(tree, TUI_STUB, THEME, () => {}, { now: () => now, stallMs: 90_000, ...actions });
}

test("a running monitor row shows the monitor glyph, its detail and a deadline countdown, never a stall badge", () => {
	const tree = new AgentTree(() => 0);
	tree.add(MONITOR_ROW);
	// 723s in, 6477s to the deadline; the row has been quiet far longer than stallMs (90s).
	const overlay = wakeOverlay(tree, {}, 723_000);
	const view = overlay.render(120).join("\n");
	assert.match(view, /◉ qualify batch1/, "a running monitor uses the ◉ glyph, not ⏳");
	assert.doesNotMatch(view, /⏳/);
	assert.match(view, /monitor-2 · exit/, "the source's detail text is shown");
	assert.match(view, /12m 3s · deadline in 1h 47m/, "elapsed plus a countdown to the deadline");
	assert.doesNotMatch(view, /stalled/, "a quiet monitor is waiting for its event, not stalled");
	overlay.dispose();
});

test("a running timer row shows the alarm glyph and a fires-in countdown", () => {
	const tree = new AgentTree(() => 0);
	tree.add(TIMER_ROW);
	const overlay = wakeOverlay(tree, {}, 0);
	const view = overlay.render(120).join("\n");
	assert.match(view, /⏰ status review/);
	assert.match(view, /fires in 49m 12s/);
	assert.doesNotMatch(view, /stalled|⏳/);
	overlay.dispose();
});

test("a settled wake row falls back to the ordinary status glyph", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ ...MONITOR_ROW, status: "stopped" });
	tree.add({ ...TIMER_ROW, status: "done" });
	const overlay = wakeOverlay(tree, {}, 723_000);
	const view = overlay.render(120).join("\n");
	assert.match(view, /■ qualify batch1/);
	assert.match(view, /✓ status review/);
	assert.doesNotMatch(view, /◉|⏰/);
	overlay.dispose();
});

test("x on a selected wake row is offered and stops it through the normal stop path", () => {
	const tree = new AgentTree(() => 0);
	tree.add(MONITOR_ROW);
	const stopped: string[] = [];
	const overlay = wakeOverlay(
		tree,
		{
			canStop: () => true,
			onStop: (id) => {
				stopped.push(id);
				return true;
			},
		},
		723_000,
	);
	const view = overlay.render(120).join("\n");
	assert.match(view, /⏎ open · x stop · esc\/F9 close/, "the hint offers x stop for the selected wake row and F9 close");
	assert.doesNotMatch(view, /X stop all/, "a wake row alone is never a stop-all group");
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["monitor:monitor-2"]);
	overlay.dispose();
});

test("s steer is never offered for a wake row, and pressing s does not open the compose line", () => {
	const tree = new AgentTree(() => 0);
	tree.add(MONITOR_ROW);
	const overlay = wakeOverlay(tree, { canSteer: () => false, canStop: () => true }, 723_000);
	assert.doesNotMatch(overlay.render(120).join("\n"), /s steer/);
	overlay.handleInput("s");
	const after = overlay.render(120).join("\n");
	assert.doesNotMatch(after, /steer ▸/, "no compose line opened");
	assert.doesNotMatch(after, /● live/, "and the overlay did not drill in");
	assert.match(after, /↑↓ navigate/, "still on the list");
	overlay.dispose();
});

test("steer follows the row: an agent beside a wake row keeps s steer, the wake row loses it", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "async:A", label: "worker" });
	tree.add(TIMER_ROW);
	const overlay = wakeOverlay(tree, { canSteer: (id) => id === "async:A" });
	assert.match(overlay.render(120).join("\n"), /s steer/, "the agent is selected first and can be steered");
	overlay.handleInput("j"); // category
	overlay.handleInput("j"); // timer
	assert.match(overlay.render(120).join("\n"), /▸\s+⏰ status review/);
	assert.doesNotMatch(overlay.render(120).join("\n"), /s steer/);
	overlay.handleInput("s");
	assert.doesNotMatch(overlay.render(120).join("\n"), /steer ▸/);
	overlay.dispose();
});

test("X stops every agent but never a monitor or a timer", () => {
	const tree = new AgentTree(() => 0);
	// Wake rows interleaved with the agents, so the filter (not insertion order) is what is tested.
	tree.add({ id: "a", label: "a" });
	tree.add(MONITOR_ROW);
	tree.add({ id: "b", label: "b" });
	tree.add(TIMER_ROW);
	tree.add({ id: "c", label: "c" });
	const stopped: string[] = [];
	const overlay = wakeOverlay(tree, {
		canStop: () => true,
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
	});
	assert.match(overlay.render(120).join("\n"), /X stop all \(3\)/, "the count is the three agents, not five rows");
	overlay.handleInput("X");
	assert.deepEqual(stopped, [], "the first press only arms");
	assert.match(overlay.render(120).join("\n"), /press X again to stop 3 running agents/);
	overlay.handleInput("X");
	assert.deepEqual(stopped, ["a", "b", "c"], "exactly the agents: the monitor and the timer are untouched");
	assert.match(overlay.render(120).join("\n"), /stop requested for 3 agents/);
	overlay.dispose();
});

test("X is not offered for one agent plus a monitor: wake rows do not make a group", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "a", label: "a" });
	tree.add(MONITOR_ROW);
	const stopped: string[] = [];
	const overlay = wakeOverlay(tree, {
		canStop: () => true,
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
	});
	assert.doesNotMatch(overlay.render(120).join("\n"), /X stop all/, "one agent is what plain x is for");
	overlay.handleInput("X");
	overlay.handleInput("X");
	assert.deepEqual(stopped, []);
	overlay.dispose();
});

test("resource category can fold and open an overview with individually stoppable scripts", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "script:1", label: "build", kind: "script", output: "build output" });
	const stopped: string[] = [];
	const overlay = wakeOverlay(tree, { canStop: (id) => id === "script:1", onStop: (id) => { stopped.push(id); return true; } });
	overlay.handleInput("k"); // select Scripts category
	assert.match(overlay.render(120).join("\n"), /▾ Scripts/);
	overlay.handleInput(" ");
	assert.doesNotMatch(overlay.render(120).join("\n"), /build/);
	overlay.handleInput(" ");
	overlay.handleInput("\n");
	assert.match(overlay.render(120).join("\n"), /Group overview · Scripts/);
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["script:1"]);
	overlay.handleInput("\n");
	assert.match(overlay.render(120).join("\n"), /build output/);
	overlay.dispose();
});

test("clicking a category in F9 folds only that category", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "script:1", label: "build", kind: "script" });
	const overlay = wakeOverlay(tree, {});
	overlay.render(120);
	overlay.handleMouse({ type: "click", button: "left", x: 4, y: 4, screenX: 4, screenY: 4, width: 120, height: 10, shift: false, alt: false, ctrl: false });
	assert.doesNotMatch(overlay.render(120).join("\n"), /build/);
	overlay.dispose();
});

test("delegate fold state is shared with the widget, and Enter still opens its group", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "batch", label: "delegate", kind: "delegate", detail: "2 legs" });
	tree.add({ id: "leg1", parentId: "batch", label: "first worker", kind: "subagent" });
	tree.add({ id: "leg2", parentId: "batch", label: "second worker", kind: "subagent" });
	const collapsedGroups = new Set<string>();
	const overlay = wakeOverlay(tree, { collapsedGroups });
	overlay.render(120);
	overlay.handleMouse({ type: "click", button: "left", x: 4, y: 4, screenX: 4, screenY: 4, width: 120, height: 10, shift: false, alt: false, ctrl: false });
	assert.ok(collapsedGroups.has("batch"));
	assert.doesNotMatch(overlay.render(120).join("\n"), /first worker|second worker/);
	overlay.handleInput(" ");
	assert.ok(!collapsedGroups.has("batch"));
	assert.match(overlay.render(120).join("\n"), /first worker/);
	overlay.handleInput("\n");
	assert.match(overlay.render(120).join("\n"), /Group overview/);
	overlay.dispose();
});

test("Exocom peer presence refreshes in F9 without gaining worker controls", () => {
	const tree = new AgentTree(() => 0);
	let peers: { key: string; name: string; status: "online" | "idle" }[] = [{ key: "1", name: "Ada", status: "online" }];
	let notify = () => {};
	let unsubscribed = false;
	const overlay = wakeOverlay(tree, {
		peerSnapshot: () => peers,
		onPeersChanged: (listener) => { notify = listener; return () => { unsubscribed = true; }; },
		canStop: () => true,
	});
	assert.match(overlay.render(120).join("\n"), /Exocom peers/);
	assert.doesNotMatch(overlay.render(120).join("\n"), /x stop|s steer|X stop all/);
	peers = [{ key: "2", name: "Bea", status: "idle" }];
	notify();
	const view = overlay.render(120).join("\n");
	assert.match(view, /Bea/);
	assert.doesNotMatch(view, /Ada/);
	overlay.dispose();
	assert.equal(unsubscribed, true);
});

test("drilling into a monitor row shows its output, the armed marker and the monitor glyph in the header", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ ...MONITOR_ROW, output: "command: node scripts/qualify.mjs" });
	const overlay = wakeOverlay(tree, { canSteer: () => false, canStop: () => true }, 723_000);
	overlay.handleInput("\n"); // a wake row is a leaf: selectable and drillable
	const lines = overlay.render(100);
	const view = lines.join("\n");
	const header = lines.find((line) => line.includes("qualify batch1"));
	assert.ok(header, "the detail header renders");
	assert.match(header, /^│\s+◉ qualify batch1\s+● armed/, "the header uses the wake glyph and the armed marker");
	assert.doesNotMatch(view, /● live/, "a wake row is armed, not a live agent");
	assert.doesNotMatch(view, /⏳/);
	assert.match(view, /monitor-2 · exit/, "the detail line is shown under the header");
	assert.match(view, /command: node scripts\/qualify\.mjs/, "the row's output is the body");
	assert.match(view, /esc back.*x stop/, "x stop is offered in the detail view");
	assert.doesNotMatch(view, /s steer/);
	overlay.dispose();
});

test("drilling into a running timer shows it as armed, with no agent-only live badge or steer hint", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ ...TIMER_ROW, output: "timer-1 · fires soon\nmessage: check the deploy" });
	// No steer handle, exactly as production has for a wake row.
	const overlay = wakeOverlay(tree, { canSteer: () => false, canStop: () => true });
	overlay.handleInput("\n");
	const view = overlay.render(120).join("\n");
	assert.match(view, /⏰ status review\s+● armed/, "the header says the alarm is armed");
	assert.doesNotMatch(view, /● live/, "a timer is not a live agent");
	assert.doesNotMatch(view, /steer unavailable/, "the steer-unavailable hint is agent chrome");
	assert.doesNotMatch(view, /s steer/);
	assert.match(view, /message: check the deploy/, "the description is still the body");
	assert.match(view, /esc back.*x stop/, "x stop is still offered");
	overlay.dispose();
});

test("a running agent without a steer handle still gets the live badge and the steer-unavailable hint", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ id: "async:A", label: "worker" });
	const overlay = wakeOverlay(tree, { canSteer: () => false });
	overlay.handleInput("\n");
	const view = overlay.render(120).join("\n");
	assert.match(view, /worker\s+● live/);
	assert.doesNotMatch(view, /● armed/);
	assert.match(view, /steer unavailable: no live handle yet/);
	overlay.dispose();
});

test("a settled wake row carries neither badge in the detail view", () => {
	const tree = new AgentTree(() => 0);
	tree.add({ ...TIMER_ROW, status: "done" });
	const overlay = wakeOverlay(tree, { canSteer: () => false });
	overlay.handleInput("\n");
	const view = overlay.render(120).join("\n");
	assert.doesNotMatch(view, /● armed|● live/);
	assert.doesNotMatch(view, /steer unavailable/);
	overlay.dispose();
});

test("opening the overlay aims at an agent, not at a monitor that happens to be listed first", () => {
	const tree = new AgentTree(() => 0);
	tree.add(MONITOR_ROW); // listed FIRST
	tree.add({ id: "async:A", label: "worker" });
	const stopped: string[] = [];
	const overlay = wakeOverlay(tree, {
		canStop: () => true,
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
	});
	const view = overlay.render(120).join("\n");
	assert.match(view, /▸ ⏳ worker/, "the agent row carries the marker");
	assert.doesNotMatch(view, /▸ ◉ qualify batch1/, "the long-running monitor does not");
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["async:A"], "a first x cannot cancel the two-hour watch");
	overlay.dispose();
});

test("the marker falls back to a wake row only when no agent is left", () => {
	const tree = new AgentTree(() => 0);
	tree.add(MONITOR_ROW);
	tree.add({ id: "async:A", label: "worker" });
	const stopped: string[] = [];
	const overlay = wakeOverlay(tree, {
		canStop: () => true,
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
	});
	assert.match(overlay.render(120).join("\n"), /▸ ⏳ worker/);
	tree.remove("async:A"); // the aimed-at agent settles; only the monitor remains
	const view = overlay.render(120).join("\n");
	assert.match(view, /▸\s+◉ qualify batch1/, "nothing else to aim at, so the monitor takes the marker");
	overlay.handleInput("x");
	assert.deepEqual(stopped, [], "the lost-aim guard still swallows the first directed key");
	overlay.dispose();
});

test("a vanished agent hands the marker to the remaining agent, not to the monitor listed before it", () => {
	const tree = new AgentTree(() => 0);
	tree.add(MONITOR_ROW);
	tree.add({ id: "async:A", label: "worker A" });
	tree.add({ id: "async:B", label: "worker B" });
	const stopped: string[] = [];
	const overlay = wakeOverlay(tree, {
		canStop: () => true,
		onStop: (id) => {
			stopped.push(id);
			return true;
		},
	});
	assert.match(overlay.render(120).join("\n"), /▸ ⏳ worker A/);
	tree.remove("async:A");
	const view = overlay.render(120).join("\n");
	assert.match(view, /▸ ⏳ worker B/, "the surviving agent inherits the marker");
	assert.doesNotMatch(view, /▸ ◉ qualify batch1/);
	overlay.handleInput("x");
	assert.deepEqual(stopped, [], "the first x after a lost aim only re-anchors (existing semantics)");
	overlay.handleInput("x");
	assert.deepEqual(stopped, ["async:B"], "the second x acts on the agent the marker shows");
	overlay.dispose();
});

test("composeAgentRow keeps the width invariant with the appended compact effort field", () => {
	const node: AgentNode = {
		id: "a",
		label: "IronVale-flow-reference · glm-5.3",
		parentId: undefined,
		status: "running",
		detail: "↑217k ↓75k",
		thinking: "xhigh",
		startedAt: 0,
		lastAdvanceAt: 0,
	};
	const wide = composeAgentRow({ node, depth: 0, selected: false, inner: 56, now: 75_000, stallMs: 90_000, theme: THEME });
	assert.ok(visibleWidth(wide) <= 56, `row exceeds inner=56 (${visibleWidth(wide)}): ${JSON.stringify(wide)}`);
	assert.match(wide, / · xhigh(?![→])/, "the requested level shows in the overlay list too");
	assert.ok(wide.includes("↑217k"), "usage detail still renders");

	const divergence = composeAgentRow({ node: { ...node, thinkingEffective: "high" }, depth: 0, selected: false, inner: 56, now: 75_000, stallMs: 90_000, theme: THEME });
	assert.ok(visibleWidth(divergence) <= 56, `row exceeds inner=56 (${visibleWidth(divergence)}): ${JSON.stringify(divergence)}`);
	assert.match(divergence, /xhigh→high/, "the settled divergence renders in the list row");

	const tight = composeAgentRow({ node: { ...node, label: "L".repeat(200), detail: "D".repeat(200) }, depth: 0, selected: true, inner: 30, now: 1_000_000, stallMs: 1, theme: THEME });
	assert.ok(visibleWidth(tight) <= 30, `row exceeds inner=30 (${visibleWidth(tight)}): ${JSON.stringify(tight)}`);
});

test("the F9 drill-in shows the effort with FULL names, divergence included", (t) => {
	const tree = new AgentTree();
	tree.add({ id: "a", label: "leg · glm-5.3", thinking: "xhigh", status: "running" });
	const overlay = openOverlay(tree);
	t.after(() => overlay.dispose());
	overlay.handleInput("\n"); // drill in
	assert.match(overlay.render(80).join("\n"), /thinking: requested xhigh/, "requested full name only before any observation");
	assert.match(overlay.render(80).join("\n"), /leg · glm-5\.3 · xhigh/, "the header names the effort after the model, like the row");

	tree.update("a", { thinkingEffective: "high" });
	assert.match(overlay.render(80).join("\n"), /thinking: requested xhigh → observed high/, "the observed full name appears only once a result reported it");

	tree.update("a", { thinking: "off" });
	assert.match(overlay.render(80).join("\n"), /thinking: requested off/, "off is a known level and is shown");
});

test("the overlay frame uses the host dialogs' border token; the title keeps accent", (t: TestContext) => {
	const tagged = { fg: (role: string, s: string) => `<${role}>${s}`, bold: (s: string) => s } as unknown as Theme;
	const tree = new AgentTree();
	tree.add({ id: "a", label: "leg", status: "running" });
	const overlay = new AgentOverlay(tree, TUI_STUB, tagged, () => {}, { canSteer: () => true });
	t.after(() => overlay.dispose());
	const rows = overlay.render(80);
	assert.match(rows[0]!, /^<border>┌─+┐$/);
	assert.match(rows.at(-1)!, /^<border>└─+┘$/);
	for (const row of rows.slice(1, -1)) assert.match(row, /^<border>│ .* <border>│$/, row);
	assert.ok(rows.some((row) => row.includes("<accent>Agents")), "the title keeps accent");
	assert.doesNotMatch(rows.join("\n"), /<accent>[┌└│]/, "no frame line is painted with accent");
});
