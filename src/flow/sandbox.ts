/**
 * Runs one model-written script in a QuickJS WebAssembly VM. Isolation is by absence: the guest has
 * the JavaScript built-ins, `args` and the host functions it is given, and nothing else (no Node
 * APIs, modules, network or timers). Only JSON text crosses the boundary, in both directions.
 *
 * This module knows nothing about workers: the caller supplies the host functions.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

export interface SandboxLimits {
	/** Heap available to the script. */
	memoryBytes: number;
	/** Longest stretch of script computation between two awaits; time spent waiting does not count. */
	sliceMs: number;
	sourceBytes: number;
	/** Size of the returned value as JSON. */
	resultBytes: number;
}

export const SANDBOX_LIMITS: SandboxLimits = { memoryBytes: 64 * 1024 * 1024, sliceMs: 2_000, sourceBytes: 64 * 1024, resultBytes: 1024 * 1024 };

/** Receives one JSON value from the script and resolves to one. A rejection reaches the script as an `Error` it can catch. */
export type HostFunction = (value: unknown) => Promise<unknown>;

/** Thrown by a host function to end the script with this message, whatever the script catches. */
export class HostStop extends Error {}

export type ScriptRun = { ok: true; value: unknown } | { ok: false; error: string };

export interface ScriptOptions {
	host: Record<string, HostFunction>;
	/** What the script reads as `args`; a value JSON cannot carry is absent. */
	args?: unknown;
	signal?: AbortSignal;
	limits?: Partial<SandboxLimits>;
}

type Runtime = typeof import("quickjs-wasi");
let loading: Promise<{ runtime: Runtime; wasm: Uint8Array }> | undefined;

function load(): Promise<{ runtime: Runtime; wasm: Uint8Array }> {
	loading ??= (async () => {
		const runtime = await import("quickjs-wasi");
		const wasm = await readFile(createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm"));
		return { runtime, wasm };
	})().catch((error) => { loading = undefined; throw error; });
	return loading;
}

const bytes = (text: string): number => Buffer.byteLength(text, "utf8");
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const SCRIPT = "flow.js";

/** The fixed line before the script, so the script's own line numbers are the ones an error reports.
 *  What varies between runs (the host's names, `args`) arrives as JSON in `__boot`, never as code.
 *  A host function is a read-only global the script cannot replace. */
const PRELUDE = [
	"(() => { const call = globalThis.__call; delete globalThis.__call;",
	"const args = ((boot) => { delete globalThis.__boot;",
	"for (const name of boot.names) Object.defineProperty(globalThis, name, { value: (value) => call(name, JSON.stringify(value === undefined ? null : value)).then(JSON.parse) });",
	"return boot.args; })(JSON.parse(globalThis.__boot));",
	"return (async () => { const value = await (async () => {",
].join(" ");

/** `SyntaxError: variable name expected (line 2)`, from a guest error or the VM's own exception. */
function describe(error: unknown): string {
	if (!error || typeof error !== "object") return String(error);
	const { name, message: text, stack } = error as { name?: unknown; message?: unknown; stack?: unknown };
	const line = typeof stack === "string" ? /flow\.js:(\d+)/.exec(stack)?.[1] : undefined;
	return `${typeof name === "string" && name ? `${name}: ` : ""}${typeof text === "string" ? text : String(error)}${line ? ` (line ${line})` : ""}`;
}

export async function runScript(source: string, options: ScriptOptions): Promise<ScriptRun> {
	const limits = { ...SANDBOX_LIMITS, ...options.limits };
	if (bytes(source) > limits.sourceBytes) return { ok: false, error: `the script exceeds ${limits.sourceBytes} bytes` };
	if (options.signal?.aborted) return { ok: false, error: "stopped" };
	const { runtime, wasm } = await load();

	// `ended` closes the VM to every later callback: a host call may settle long after the script did.
	let ended: string | undefined;
	let sliceEnd = 0;
	let returned = false;
	let hostCalls = 0;
	let end: (reason: string) => void = () => {};
	const closed = new Promise<string>((resolve) => { end = (reason) => { ended ??= reason; resolve(ended); }; });
	const overran = `the script computed for more than ${limits.sliceMs} ms without awaiting`;
	const vm = await runtime.QuickJS.create({
		wasm,
		memoryLimit: limits.memoryBytes,
		interruptHandler: () => ended !== undefined || performance.now() > sliceEnd,
	});
	/** Run the script until it next waits. An interrupt or a VM fault ends the run. */
	const pump = (): void => {
		if (ended !== undefined) return;
		sliceEnd = performance.now() + limits.sliceMs;
		try { vm.executePendingJobs(); }
		catch (error) { end(/interrupted/.test(message(error)) ? overran : message(error)); }
		// Only a host call can wake a waiting script. With none running, nothing ever will: a headless
		// session would block on it for good. Checked after this turn's microtasks, where a script that
		// just returned has said so.
		if (hostCalls === 0) setImmediate(() => { if (hostCalls === 0 && !returned) end("the script is waiting and nothing it started is still running"); });
	};
	const onAbort = (): void => end("stopped");
	options.signal?.addEventListener("abort", onAbort, { once: true });
	try {
		// Loading the VM took a moment, and a signal that aborted meanwhile never fires its listener.
		if (options.signal?.aborted) return { ok: false, error: "stopped" };
		const call = vm.newFunction("__call", (nameHandle, jsonHandle) => {
			const name = nameHandle.toString();
			const deferred = vm.newPromise();
			hostCalls++;
			const settle = (kind: "resolve" | "reject", text: string): void => {
				hostCalls--;
				if (ended !== undefined) return;
				try {
					const value = kind === "resolve" ? vm.newString(text) : vm.newError(text);
					deferred[kind](value);
					value.dispose();
				} catch (error) {
					end(message(error)); // the VM could not take the value: the script would wait for good
				}
				pump();
			};
			void (async () => {
				// The script can reach `call` itself, so a name is checked against the host's own functions.
				if (!Object.hasOwn(options.host, name)) throw new Error(`${name} is not a host function`);
				// Serialised here, so a value JSON cannot carry is the call's failure like any other.
				return JSON.stringify((await options.host[name]!(JSON.parse(jsonHandle.toString()))) ?? null) ?? "null";
			})().then(
				(json) => settle("resolve", json),
				(error) => (error instanceof HostStop ? end(error.message) : settle("reject", message(error))),
			);
			return deferred.handle;
		});
		vm.setProp(vm.global, "__call", call);
		call.dispose();
		const boot = vm.newString(JSON.stringify({ names: Object.keys(options.host), args: options.args }));
		vm.setProp(vm.global, "__boot", boot);
		boot.dispose();
		sliceEnd = performance.now() + limits.sliceMs;
		const promise = vm.evalCode(`${PRELUDE}${source}\n})(); return JSON.stringify(value === undefined ? null : value); })(); })()`, SCRIPT);
		const outcome = vm.resolvePromise(promise).finally(() => { returned = true; });
		pump();
		const settled = await Promise.race([outcome, closed]);
		if (typeof settled === "string") return { ok: false, error: settled };
		if ("error" in settled) {
			const text = describe(vm.dump(settled.error));
			return { ok: false, error: /interrupted/.test(text) ? overran : text };
		}
		const json = settled.value.toString();
		if (bytes(json) > limits.resultBytes) return { ok: false, error: `the script's result exceeds ${limits.resultBytes} bytes` };
		return { ok: true, value: JSON.parse(json) };
	} catch (error) {
		// A syntax error, or a fault while the first stretch ran.
		return { ok: false, error: ended ?? (/interrupted/.test(message(error)) ? overran : describe(error)) };
	} finally {
		ended ??= "finished";
		options.signal?.removeEventListener("abort", onAbort);
		try { vm.dispose(); } catch { /* a faulted VM is unreachable either way */ }
	}
}
