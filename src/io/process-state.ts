import { execFileSync } from "node:child_process";

/** Same-host ownership. Only ESRCH proves that a recorded process has exited. */
export function processState(pid: number): "alive" | "dead" | "unknown" {
	if (!Number.isSafeInteger(pid) || pid <= 0) return "unknown";
	if (pid === process.pid) return "alive";
	try { process.kill(pid, 0); return "alive"; }
	catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH" ? "dead" : "unknown"; }
}

/** When this process started (epoch ms). Fixed for its lifetime, whatever the clock does later. */
export const PROCESS_STARTED_AT = Math.round(performance.timeOrigin);

/** When the system created a running process (epoch ms), or undefined when that is not known for certain. Only
 * Windows is asked: it reuses ids within seconds and records the time once, while Linux derives it from the
 * current clock. Takes about half a second. */
function processCreatedAt(pid: number): number | undefined {
	if (process.platform !== "win32") return undefined;
	// Win32_Process also answers for system processes, which Get-Process refuses to an ordinary user.
	const query = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CreationDate.ToUniversalTime().ToString('o')`;
	try {
		const created = Date.parse(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, windowsHide: true }).trim());
		return Number.isFinite(created) ? created : undefined;
	} catch { return undefined; }
}

/**
 * Whether the process that recorded its id together with its own {@link PROCESS_STARTED_AT} still runs. Systems hand
 * a dead process's id to a new one, so an id in use proves nothing by itself. A process is always created before it
 * can record its start, however slow the machine, so one created after that moment is another process. Without a
 * certain answer the recorded owner keeps its protection.
 */
export function ownerState(pid: number, startedAt: number): "alive" | "dead" | "unknown" {
	const state = processState(pid);
	if (state === "dead" || !Number.isSafeInteger(pid) || pid <= 0) return state;
	const created = pid === process.pid ? PROCESS_STARTED_AT : processCreatedAt(pid);
	return created !== undefined && created > startedAt + 1_000 ? "dead" : state;
}
