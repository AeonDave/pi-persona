import { spawn } from "node:child_process";
import { writeFileSync, writeSync } from "node:fs";

const [role, ...args] = process.argv.slice(2);

if (role === "descendant") {
	const [marker] = args;
	if (marker !== undefined) {
		process.stdout.on("error", () => {});
		setTimeout(() => {
			writeFileSync(marker, "x");
			process.stdout.write("late-output");
		}, 1500);
	}
	// Outlive the test deadlines even with idle pipes, but expire if the test runner itself dies.
	setTimeout(() => {}, 60_000);
} else if (role === "launcher") {
	const [lifetime, ...marker] = args;
	// Detached so the descendant keeps the pipes when the launcher exits on Windows too.
	const child = spawn(process.execPath, [import.meta.filename, "descendant", ...marker], {
		stdio: ["ignore", "inherit", "inherit"], detached: true, windowsHide: true,
	});
	child.unref();
	console.log("pid:" + child.pid);
	if (lifetime === "hold") setTimeout(() => {}, 60_000);
} else if (role === "host") {
	const [lifetime, stopDelay] = args;
	const { startMonitorProcess } = await import("../../src/monitor/process.ts");
	let out = "";
	let stopScheduled = false;
	let stopped = false;
	let late = 0;
	const note = () => { if (stopped) late++; };
	const handle = startMonitorProcess({
		command: process.execPath, args: [import.meta.filename, "launcher", lifetime],
		cwd: process.cwd(), label: "integration", mode: "exit",
	}, {
		onStdout(chunk) {
			note();
			out += chunk;
			if (stopDelay === undefined || stopScheduled || !/pid:\d+\r?\n/.test(out)) return;
			stopScheduled = true;
			writeSync(1, out);
			setTimeout(() => {
				handle.stop();
				stopped = true;
			}, Number(stopDelay));
		},
		onStderr: note,
		onError(error) {
			note();
			writeSync(2, error.message);
			process.exitCode = 2;
		},
		onExit() {
			note();
			if (stopDelay === undefined) writeSync(1, out);
		},
	});
	if (stopDelay !== undefined) process.on("exit", () => writeSync(1, "\nlate:" + late));
} else {
	throw new Error("Unknown monitor fixture role: " + role);
}
