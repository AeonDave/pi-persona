import { parseArgs } from "@earendil-works/pi-coding-agent";

/** Pi consumes --agent-dir and its operand before parsing any other option. */
export function piCliArgs(argv: readonly string[]): string[] {
	const args: string[] = [];
	for (let index = 2; index < argv.length; index++) {
		const arg = argv[index]!;
		if (arg === "--") {
			args.push(...argv.slice(index));
			break;
		}
		if (arg === "--agent-dir") {
			index++;
			continue;
		}
		args.push(arg);
	}
	return args;
}

export function cliContextFilesDisabled(argv: readonly string[]): boolean {
	return parseArgs(piCliArgs(argv)).noContextFiles === true;
}
