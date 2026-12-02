import { setTimeout as delay } from "node:timers/promises";

const [, , mode, delayMs, payload] = process.argv;

if (Number(delayMs) > 0) await delay(Number(delayMs));
if (mode === "ignore-sigterm") process.on("SIGTERM", () => {});

// Keep the record boundaries, including an optional unterminated final record.
process.stdout.write(payload);
if (mode !== "exit") setInterval(() => {}, 1_000);
