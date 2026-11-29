import { resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** Resolve after Pi applies --agent-dir. PI_AGENT_DIR applies when Pi has no explicit profile. */
export function userAgentDir(): string {
	const personaOverride = process.env.PI_CODING_AGENT_DIR ? undefined : process.env.PI_AGENT_DIR;
	return resolve(personaOverride || getAgentDir());
}
