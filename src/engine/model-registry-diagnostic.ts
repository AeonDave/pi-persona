import { stripVTControlCharacters } from "node:util";

/** Pi lists the file-level diagnostic first, before provider or availability diagnostics. */
export function modelConfigRemedy(diagnostic: string): string | undefined {
	if (/^(?:Invalid models\.json schema|Failed to (?:load|parse) models\.json):/.test(diagnostic)) {
		return "Pi could not load the active profile's models.json. Check that file before retrying.";
	}
	return undefined;
}

const WARNING = "Warning: models.json error:";

/** Pi writes one multiline registry diagnostic, but stderr is an unframed byte stream.
 * Error text can quote arbitrary configuration, even a newline followed by "Error:". */
export function safeChildStderr(stderr: string): { stderr: string; modelConfigUnavailable?: true } {
	const start = stderr.indexOf(WARNING);
	if (start < 0) return { stderr };
	const prefix = stripVTControlCharacters(stderr.slice(0, start));
	const diagnostic = stderr.slice(start + WARNING.length).trimStart();
	const remedy = modelConfigRemedy(diagnostic);
	if (remedy) return { stderr: `${prefix}Warning: ${remedy}`, modelConfigUnavailable: true };
	return { stderr: `${prefix}Warning: Pi reported a model registry warning. Check the active profile's startup diagnostics.` };
}
