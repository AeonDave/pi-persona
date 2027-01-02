/** One external Pi, not a worker. Pi owns the session, trust prompt, tools and Exocom. */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "../core/types.ts";
import { getPiInvocation } from "../engine/child.ts";
import { userAgentDir } from "./agent-dir.ts";
import { parsePiCliArgs } from "../io/pi-cli-args.ts";

export interface Destination {
	cwd: string;
	persona: string;
	model: string;
	thinking: ThinkingLevel;
	scope?: string;
	run: boolean;
}

export function terminalEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env = { ...source };
	for (const key of Object.keys(env)) {
		if (/^(?:HERDR.*|TERM_PROGRAM.*|TMUX.*|PI_PERSONA_(?:BUS.*|HANDLE|DISABLE|LEG|MEMORY_PERSONA))$/i.test(key)) delete env[key];
	}
	// --agent-dir is already in Pi's environment. Keep PI_AGENT_DIR a Persona-only override.
	if (env.PI_AGENT_DIR) env.PI_AGENT_DIR = resolve(env.PI_AGENT_DIR);
	env.PI_PERSONA_EXOCOM = "off"; // Only the approved --exocom=<scope> opts this instance back in.
	return env;
}

export function terminal(cwd: string, args: string[]): Promise<void> {
	const pi = getPiInvocation(args);
	if (!isAbsolute(pi.command)) throw new Error("Cannot locate the current Pi executable.");
	if (pi.args.length > args.length) pi.args[0] = resolve(pi.args[0]!);
	const argv = [pi.command, ...pi.args];
	const paths = process.platform === "win32"
		? [join(process.env.ProgramFiles ?? "", "WezTerm", "wezterm.exe"), join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WindowsApps", "wt.exe")]
		: ["/usr/bin/gnome-terminal", "/usr/bin/wezterm", "/usr/local/bin/wezterm", "/Applications/WezTerm.app/Contents/MacOS/wezterm"];
	const app = paths.find(p => isAbsolute(p) && lstatSync(p, { throwIfNoEntry: false }));
	if (!app) throw new Error("No supported external terminal found (WezTerm, Windows Terminal or GNOME Terminal).");
	const wt = app.endsWith("wt.exe");
	if (wt && [cwd, ...argv].some(arg => /[;"%]/.test(arg))) throw new Error("Unsafe Windows Terminal argument.");
	const prefix = wt ? ["-w", "new", "new-tab", "-d", cwd] : app.endsWith("gnome-terminal")
		? ["--window", `--working-directory=${cwd}`, "--"] : ["start", "--always-new-process", "--cwd", cwd, "--"];
	return new Promise((ok, fail) => {
		const child = spawn(app, [...prefix, ...argv], { cwd, env: terminalEnvironment(process.env), shell: false, stdio: "ignore", detached: true });
		child.once("error", fail);
		child.once("spawn", () => { child.unref(); ok(); });
	});
}

const ttl = 120_000;
const idFor = (data: string) => `handoff-${createHash("sha256").update(data).digest("hex")}`;
const file = (id: string) => join(userAgentDir(), "persona", `${id}.json`);
export function pendingHandoff(id: string): boolean {
	if (!/^handoff-[a-f0-9]{64}$/.test(id)) return false;
	const info = lstatSync(file(id), { throwIfNoEntry: false });
	return !!info?.isFile() && info.size <= 128 * 1024;
}

/** Pi runs the existing command after TUI startup. Only an opaque ID goes on the command line. */
export async function openHandoff(target: Destination, text: string, launch = terminal) {
	const host = parsePiCliArgs(process.argv);
	if (host.systemPrompt || host.appendSystemPrompt || host.extensions || host.skills || host.promptTemplates || host.themes || host.noExtensions) {
		throw new Error("Use a configured Pi profile instead of one-off CLI resources for a separate session.");
	}
	const flags = host.resumeFlags.filter(arg => arg !== "--approve" && arg !== "-a");
	const data = JSON.stringify({ ...target, text, nonce: randomUUID(), expires: Date.now() + ttl });
	const id = idFor(data), path = file(id);
	const args = [...flags, "--session-id", id, `--persona=${target.persona}`,
		"--model", target.model, "--thinking", target.thinking];
	if (host.offline) args.push("--offline");
	if (target.scope) args.push(`--exocom=${target.scope}`);
	mkdirSync(join(userAgentDir(), "persona"), { recursive: true, mode: 0o700 });
	writeFileSync(path, data, { mode: 0o600, flag: "wx" });
	const remove = () => { try { rmSync(path, { force: true }); } catch { /* expired even if cleanup failed */ } };
	try { await launch(target.cwd, [...args, "--", "/handoff"]); }
	catch (error) { remove(); throw error; }
	setTimeout(remove, ttl).unref();
}

export function receiveHandoff(pi: ExtensionAPI, ctx: ExtensionCommandContext, persona: string, scope?: string): boolean {
	const id = ctx.sessionManager.getSessionId();
	if (!pendingHandoff(id)) return false;
	const data = readFileSync(file(id), "utf8");
	rmSync(file(id)); // Only the reader that successfully removes the file may use it.
	if (idFor(data) !== id) throw new Error("Handoff changed.");
	const draft = JSON.parse(data) as Destination & { text: string; expires: number };
	if (draft.expires <= Date.now() || relative(realpathSync(ctx.cwd), draft.cwd) || ctx.ui.getEditorText() ||
		ctx.sessionManager.getEntries().some(e => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"))) {
		throw new Error("Expired handoff or destination is not a fresh session in the approved directory.");
	}
	const matches = persona === draft.persona && `${ctx.model?.provider}/${ctx.model?.id}` === draft.model &&
		ctx.thinkingLevel === draft.thinking && (!draft.scope || draft.scope === scope);
	if (draft.run && matches && ctx.isProjectTrusted() && ctx.isIdle() && !ctx.hasPendingMessages()) {
		pi.sendUserMessage(draft.text, { expandPromptTemplates: false });
	} else {
		ctx.ui.setEditorText(draft.text);
		if (!matches || draft.run) ctx.ui.notify("Draft only: check project trust, persona, model, thinking and Exocom before sending.", "warning");
	}
	return true;
}
