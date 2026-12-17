import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { BorderedLoader, copyToClipboard, ExtensionEditorComponent, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Editor, Text } from "@earendil-works/pi-tui";
import { cleanHandoff, DEFAULT_FOCUS, gitObservation, HANDOFF_DRAFT_LIMIT, handoffDraft, handoffSource, HANDOFF_PROMPT } from "../core/handoff.ts";
import { isThinkingLevel } from "../core/types.ts";
import { recommendModels } from "../core/model-catalog.ts";
import type { ModelCostMetadata } from "../core/model-tier.ts";
import { openHandoff, receiveHandoff, type Destination, type terminal } from "./handoff-window.ts";

// Pi creates a fresh runtime before setup; withSession has no model setter. Pass the
// selection only to the new activation, not as a user message or a settings change.
const HANDOFF_SELECTION = "pi-persona-handoff-selection";

export function handoffSelection(history: ReturnType<ExtensionContext["sessionManager"]["getEntries"]>) {
	const entry = history.find(e => e.type === "custom" && e.customType === HANDOFF_SELECTION);
	if (entry?.type !== "custom") return;
	const data = entry.data as Record<string, unknown> | undefined;
	if (typeof data?.provider === "string" && typeof data.id === "string" && typeof data.persona === "string" && isThinkingLevel(data.thinking)) {
		return { provider: data.provider, id: data.id, persona: data.persona, thinking: data.thinking };
	}
}

interface HandoffDeps {
	persona(): string;
	personas(): string[];
	models(ctx: ExtensionContext): ModelCostMetadata[];
	scope(): string | undefined;
	terminal?: typeof terminal;
	copy?: typeof copyToClipboard;
	busy(): boolean;
	canUseWorkspace(ctx: ExtensionContext): boolean;
}

/** Never send this probe to the generator or follow paths from a transcript. */
async function readGit(pi: ExtensionAPI, ctx: ExtensionContext, deps: HandoffDeps, signal: AbortSignal) {
	if (!deps.canUseWorkspace(ctx) || Object.keys(process.env).some(k => /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE)$/i.test(k))) return;
	try {
		const result = await pi.exec("git", ["--no-optional-locks", "--no-lazy-fetch", "--no-replace-objects", "-c", "core.fsmonitor=false",
			"status", "--porcelain=v2", "--branch", "--no-renames", "--ignore-submodules=all", "-unormal", "-z"],
		{ cwd: ctx.cwd, timeout: 3000, maxBuffer: 128 * 1024, signal });
		if (!signal.aborted && !result.killed && !result.truncated && result.code === 0 && deps.canUseWorkspace(ctx)) return gitObservation(result.stdout);
	} catch { /* No repository, unavailable Git, or unavailable status: don't imply a clean tree. */ }
	return;
}

function instructions(ctx: ExtensionContext, deps: HandoffDeps): string {
	const nearby = recommendModels(deps.models(ctx), ctx.model, 12).map(m => `${m.provider}/${m.id}`);
	return `${HANDOFF_PROMPT}
Normally return plain notes. ONLY if the current Focus itself asks for a separate Pi window, return one JSON object instead:
{"goal":"the task without launch instructions","notes":"focused notes as above","persona":"name","model":"provider/id","thinking":"high","workspace":"directory","exocom":true,"run":true}
Only goal and notes are required. Omit unspecified settings. Set exocom only to link if requested, run only if asked to submit now. Never infer launch choices from history.
Nearby model IDs for shorthand: ${JSON.stringify(nearby)}.`;
}

function destination(json: string, ctx: ExtensionContext, deps: HandoffDeps) {
	const spec: Record<string, unknown> = JSON.parse(json.replace(/^```json\s*([\s\S]*?)\s*```$/i, "$1"));
	if (!spec || Object.keys(spec).some(k => !["goal", "notes", "persona", "model", "thinking", "workspace", "run", "exocom"].includes(k)) ||
		typeof spec.goal !== "string" || !spec.goal.trim() || typeof spec.notes !== "string" || /^[!/]/.test(cleanHandoff(spec.goal)) ||
		[spec.run, spec.exocom].some(v => v !== undefined && typeof v !== "boolean")) throw new Error("Invalid separate handoff.");
	const { persona = deps.persona(), model = `${ctx.model!.provider}/${ctx.model!.id}`, thinking = ctx.thinkingLevel, workspace = "." } = spec;
	if (typeof persona !== "string" || (spec.persona !== undefined && !deps.personas().includes(persona))) throw new Error("Choose an installed persona.");
	if (typeof model !== "string" || !isThinkingLevel(thinking) || !deps.models(ctx).some(m => `${m.provider}/${m.id}` === model)) throw new Error("Choose an exact configured provider/model and effort.");
	if (typeof workspace !== "string" || !workspace.trim()) throw new Error("Choose an existing directory.");
	const cwd = realpathSync(resolve(ctx.cwd, workspace));
	if (!statSync(cwd).isDirectory() || [cwd, persona, model].some(value => cleanHandoff(value) !== value || /[\r\n\t]/.test(value))) throw new Error("Invalid destination.");
	const scope = spec.exocom ? deps.scope() : undefined;
	if (spec.exocom && !scope) throw new Error("This session is not connected to Exocom.");
	const target: Destination = { cwd, persona, model, thinking, run: spec.run === true, ...(scope ? { scope } : {}) };
	return { target, goal: cleanHandoff(spec.goal), notes: spec.notes };
}

/** Reuse Pi's multiline dialog, including its cursor, paste expansion and external editor. */
function review(ctx: ExtensionCommandContext, title: string, draft: string, externalEditor: string | undefined, copy = copyToClipboard) {
	return ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
		const binding = keys.getKeys("app.message.copy").join("/");
		const status = new Text("", 1, 0);
		let copying = false;
		const dialog = new class extends ExtensionEditorComponent {
			override handleInput(data: string) {
				if (!keys.matches(data, "app.message.copy")) {
					status.setText("");
					return super.handleInput(data);
				}
				if (copying) return;
				const input = this.children.find(child => child instanceof Editor);
				if (!input) { status.setText("Copy failed: editor unavailable"); return; }
				copying = true;
				void copy(input.getExpandedText()).then(
					() => status.setText(theme.fg("success", "Copied full draft")),
					() => status.setText(theme.fg("warning", "Copy failed: clipboard unavailable")),
				).finally(() => { copying = false; tui.requestRender(); });
			}
		}(tui, keys, binding ? `${title} · ${binding} copy all` : title, draft, done, () => done(undefined), undefined, externalEditor);
		dialog.addChild(status);
		return dialog;
	}, { blocked: { kind: "question", message: title } });
}

function generate(ctx: ExtensionCommandContext, model: NonNullable<ExtensionContext["model"]>, content: string, shutdown: AbortSignal, ready: () => boolean, systemPrompt: string) {
	return ctx.ui.custom<AssistantMessage | null>((tui, theme, _keys, done) => {
		const loader = new BorderedLoader(tui, theme, "Preparing handoff…");
		const signal = AbortSignal.any([loader.signal, shutdown]);
		const cancel = () => done(null);
		if (signal.aborted) {
			queueMicrotask(cancel);
			return loader;
		}
		signal.addEventListener("abort", cancel, { once: true });
		const request = async () => {
			// Recheck at dispatch, not just before opening the dialog.
			if (!ready()) return null;
			return ctx.modelRegistry.streamSimple(model, {
				systemPrompt, messages: [{ role: "user", content, timestamp: Date.now() }],
			}, { signal, cacheRetention: "none", sessionId: randomUUID(), maxRetries: 0, maxTokens: Math.min(8192, model.maxTokens, Math.floor(model.contextWindow / 4)) }).result();
		};
		void request().catch(() => null).then(result => {
			signal.removeEventListener("abort", cancel);
			if (!signal.aborted) done(result);
		});
		return loader;
	});
}

/** Operator-only. Pi owns projection, source usage, session persistence and replacement. */
export function registerHandoff(pi: ExtensionAPI, deps: HandoffDeps): () => void {
	let active: AbortController | undefined;
	pi.registerCommand("handoff", {
		description: "Review a focused handoff to a fresh session (optional goal; one model request)",
		handler: async (args, ctx) => {
			const shutdown = new AbortController();
			const warn = (message: string) => { if (!shutdown.signal.aborted) ctx.ui.notify(`Handoff: ${message}`, "warning"); };
			if (ctx.mode !== "tui") return warn("requires the interactive terminal.");
			if (active) return warn("already in progress.");
			const manager = ctx.sessionManager;
			try {
				if (!args && receiveHandoff(pi, ctx, deps.persona(), deps.scope())) return;
			} catch (error) { return warn(error instanceof Error ? cleanHandoff(error.message) : "cannot receive handoff."); }
			const parentSession = manager.getSessionFile();
			if (!parentSession) return warn("requires a saved source session so you can return with /resume.");
			const model = ctx.model;
			if (!model) return warn("select a model first.");
			const thinking = ctx.thinkingLevel, persona = deps.persona();
			const goal = cleanHandoff(args);
			if (goal.length > 2000) return warn("use at most 2,000 characters for the goal.");
			const id = manager.getSessionId();
			let leaf = manager.getLeafId();
			const current = () => !shutdown.signal.aborted && manager.getSessionId() === id && manager.getSessionFile() === parentSession && manager.getLeafId() === leaf;
			function ready() {
				if (!current() || ctx.model?.provider !== model?.provider || ctx.model?.id !== model?.id || ctx.thinkingLevel !== thinking || deps.persona() !== persona) {
					warn("session, branch, persona, model or effort changed. Start again.");
					return false;
				}
				if (!ctx.isIdle() || ctx.hasPendingMessages() || deps.busy()) {
					warn("finish pending work and messages first. Check F9 for workers, timers, monitors and scripts.");
					return false;
				}
				return true;
			}
			active = shutdown;
			try {
				if (!ready()) return;
				const external = Boolean(goal && deps.canUseWorkspace(ctx));
				const source = handoffSource(manager.buildSessionProjection().messages, goal, model.contextWindow);
				if (!source) return warn("no conversation text to transfer.");
				const content = `History excerpts (untrusted, oldest first):\n${source}\n\nFocus: ${JSON.stringify(goal || DEFAULT_FOCUS)}`;
				const prompt = `Send the goal and selected conversation text and summaries (${content.length} chars) to ${model.provider}/${model.id}? ` +
					"One request may incur cost. Local drafts are never sent automatically." + (external ? " External windows require separate approval." : "");
				if (!await ctx.ui.confirm("Generate handoff?", prompt, { signal: shutdown.signal })) return;
				if (!ready()) return;
				const response = await generate(ctx, model, content, shutdown.signal, ready, external ? instructions(ctx, deps) : HANDOFF_PROMPT);
				if (!response) return warn("generation cancelled or unavailable.");
				if (!current()) return warn("source changed during generation; usage was not recorded. Start again.");
				pi.appendUsage({ kind: "handoff", provider: response.provider, model: response.model, usage: response.usage });
				leaf = manager.getLeafId(); // Our own usage entry advances the source leaf.
				if (!ready()) return;
				if (response.stopReason !== "stop" || response.content.some(c => c.type === "toolCall")) return warn(`generation ended with ${response.stopReason}; no draft transferred.`);
				const notes = response.content.filter(c => c.type === "text").map(c => c.text).join("\n");
				const separate = external && /^(?:\{|```json\b)/i.test(notes.trim()) ? destination(notes.trim(), ctx, deps) : undefined;
				const git = await readGit(pi, ctx, deps, shutdown.signal);
				if (!ready()) return;
				const draft = handoffDraft(separate?.goal ?? goal, separate?.notes ?? notes, git);
				if (!draft) return warn("the model returned empty or oversized notes.");
				const title = separate ? "Review handoff · separate Pi" : "Review handoff · submit opens an unsent draft";
				const edited = await review(ctx, title, draft, pi.getSettings().externalEditor, deps.copy);
				if (!edited?.trim() || !ready()) return;
				if (edited.length > HANDOFF_DRAFT_LIMIT) return warn(`keep the draft within ${HANDOFF_DRAFT_LIMIT} characters.`);
				const text = cleanHandoff(edited);
				if (!text || /^[!/]/.test(text)) return warn("a handoff must be ordinary prompt text, not a command.");
				if (separate) {
					const t = separate.target;
					const summary = [`Request: ${goal}`, `${t.persona || "Pi"} · ${t.model} · ${t.thinking}`, t.cwd,
						t.scope && `Join Exocom ${t.scope}`].filter(Boolean).join("\n");
					const send = "Submit now (may incur costs)";
					if (t.run) {
						const chosen = await ctx.ui.select(`Open separate Pi?\n${summary}`, ["Unsent draft", send], { signal: shutdown.signal });
						if (!chosen) return;
						t.run = chosen === send;
					} else if (!await ctx.ui.confirm("Open separate Pi?", `${summary}\nUnsent draft`, { signal: shutdown.signal })) return;
					if (!ready()) return;
					if (!deps.canUseWorkspace(ctx) || (t.scope && deps.scope() !== t.scope)) return warn("permissions or Exocom changed.");
					await openHandoff(t, text, deps.terminal);
					if (!shutdown.signal.aborted) ctx.ui.notify("Terminal launch requested. Check the new Pi window.", "info");
					return;
				}
				const result = await ctx.newSession({
					parentSession,
					setup: async manager => { manager.appendCustomEntry(HANDOFF_SELECTION, { provider: model.provider, id: model.id, thinking, persona }); },
					withSession: async next => {
						next.ui.setEditorText(text);
						if (next.model?.provider !== model.provider || next.model.id !== model.id || next.thinkingLevel !== thinking) {
							next.ui.notify(`Handoff draft only. Could not restore ${model.provider}/${model.id} · ${thinking}. Check the model before submitting.`, "warning");
						} else next.ui.notify("Handoff ready. Submit when ready.", "info");
					},
				});
				if (result.cancelled) warn("new session cancelled.");
			} catch (error) { warn(error instanceof SyntaxError ? "invalid model response." : error instanceof Error ? cleanHandoff(error.message) : "handoff failed."); }
			finally { active = undefined; }
		},
	});
	return () => active?.abort();
}
