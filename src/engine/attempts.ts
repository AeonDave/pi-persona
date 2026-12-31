/**
 * Reports every call of an engine as it returns. Install it BELOW any decorator that retries: once
 * `withModelFallback` has folded two routes into one result, neither model nor cause nor usage of the
 * first can be recovered. A rejected call reports nothing: it has no usage, and zero would be a claim.
 */

import type { StrategyEngine } from "../orchestration/sdk.ts";
import type { AgentResult } from "../orchestration/types.ts";

export function withAttemptObserver(engine: StrategyEngine, onAttempt: (result: AgentResult) => void): StrategyEngine {
	return {
		async run(spec, onProgress, signal, onSteerable) {
			const result = await engine.run(spec, onProgress, signal, onSteerable);
			try {
				onAttempt(result);
			} catch {
				// Observation only: a broken observer cannot discard billed work or stop recovery.
			}
			return result;
		},
	};
}
