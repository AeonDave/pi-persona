/**
 * Which drawing characters the terminal can show. The one place where Windows, Linux and macOS differ
 * for cell drawings (image previews and charts). Pure: the caller passes the environment.
 *
 * - `full`: quadrants, eighth blocks and Braille.
 * - `basic`: half and full blocks only, the set of the Linux console and of the old Windows console.
 * - `ascii`: no color or no UTF-8.
 */
export type TerminalGlyphs = "ascii" | "basic" | "full";

export function terminalGlyphs(env: Readonly<Record<string, string | undefined>>, platform: string): TerminalGlyphs {
	const term = (env.TERM ?? "").toLowerCase();
	// POSIX treats an empty locale variable as unset.
	const locale = (env.LC_ALL || env.LC_CTYPE || env.LANG || "").toLowerCase();
	if (env.NO_COLOR !== undefined || term === "dumb" || (locale && !/utf-?8/.test(locale))) return "ascii";
	const oldWindowsConsole = platform === "win32" && !term && !env.WT_SESSION && !env.WT_PROFILE_ID && !env.TERM_PROGRAM;
	return term === "linux" || oldWindowsConsole ? "basic" : "full";
}
