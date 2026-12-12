/** API baseline of the current stable Pi target. Update with the four pinned development
 * packages and qualify the installed artifact; historical host releases are not maintained.
 * Keep README.md aligned. Host peers remain "*" because Pi supplies them through its loader. */
export const MIN_PI_VERSION = "1.10.0";

const minimum = MIN_PI_VERSION.split(".").map(Number);

/** A prerelease of the minimum precedes its stable release. Build metadata has no precedence. */
export function isSupportedPiVersion(version: string): boolean {
	const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version);
	if (!match) return false;
	const parts = match.slice(1, 4).map(Number);
	if (!parts.every(Number.isSafeInteger)) return false;
	for (const [index, floor] of minimum.entries()) {
		const part = parts[index]!;
		if (part !== floor) return part > floor;
	}
	return match[4] === undefined;
}
