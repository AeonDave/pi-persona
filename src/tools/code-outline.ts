import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { type Static, Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { fenceUntrusted } from "../core/fence.ts";
import { CODE_OUTLINE_MAX_INPUT_BYTES, CODE_OUTLINE_MAX_LIMIT, CODE_OUTLINE_MAX_OUTPUT_BYTES, CODE_OUTLINE_MAX_STRUCTURED_BYTES, outlineParsedCode } from "../core/code-outline.ts";
import { readBoundedRegularFile } from "../io/read-bounded-file.ts";
import { formatOutlineSymbol, renderOutlineCall, renderOutlineResult } from "../ui/code-outline.ts";

const parameters = Type.Object({
	path: Type.String({ description: "One local JavaScript, TypeScript, Python, Go, Rust, C-family, C# source file; absolute or relative to the current project cwd" }),
	query: Type.Optional(Type.String({ description: "Optional literal, case-insensitive substring of a symbol name, kind, or container" })),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: CODE_OUTLINE_MAX_LIMIT, description: "Maximum symbol rows (default 80)" })),
});

const outputSchema = Type.Object({
	symbols: Type.Array(Type.Object({
		name: Type.String(), kind: Type.String(), container: Type.Optional(Type.String()),
		startLine: Type.Integer({ minimum: 1 }), endLine: Type.Integer({ minimum: 1 }),
	}, { additionalProperties: false }), { maxItems: CODE_OUTLINE_MAX_LIMIT }),
	totalMatches: Type.Integer({ minimum: 0 }),
	returned: Type.Integer({ minimum: 0, maximum: CODE_OUTLINE_MAX_LIMIT }),
	hasMore: Type.Boolean(),
	truncated: Type.Boolean(),
	language: Type.String(),
	grammar: Type.String(),
	sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
}, { additionalProperties: false });

type AuthorizationCheck = () => boolean | Promise<boolean>;

export interface CodeOutlineToolOptions {
	/** Call-time gate supplied by the eventual integration; this module defines no permission policy. */
	authorize?: AuthorizationCheck;
}
export type CodeOutlineToolDetails = Static<typeof outputSchema>;

function displayPath(path: string): string {
	const quoted = JSON.stringify(path);
	if (Buffer.byteLength(quoted) <= 4096) return quoted;
	return `${JSON.stringify(Array.from(path).slice(-256).join(""))} (path suffix; leading characters omitted)`;
}

export function makeCodeOutlineTool(options: CodeOutlineToolOptions = {}): ToolDefinition<typeof parameters, CodeOutlineToolDetails> {
	return {
		name: "code_outline",
		label: "Code outline",
		description: "Read one JavaScript, TypeScript, Python, Go, Rust, C-family, or C# source file and return a compact syntax-AST symbol outline. C-family files use the C++ grammar, so C is not compiler-validated. Structural/work/metadata limits reject overly complex files: use a smaller or less deeply nested source file; query/limit do not bypass these limits. Does not dump source or prove runtime behavior.",
		promptSnippet: "Inspect declarations in one supported source file with code_outline",
		parameters,
		outputSchema,
		renderShell: "self",
		renderCall: renderOutlineCall,
		renderResult: renderOutlineResult,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			if (options.authorize && !(await options.authorize())) throw new Error("code_outline is not authorized in this context");
			const target = isAbsolute(params.path) ? params.path : resolve(ctx.cwd, params.path);
			const bytes = await readBoundedRegularFile(target, { label: "Code outline", maxBytes: CODE_OUTLINE_MAX_INPUT_BYTES, limitLabel: "256 KiB" }, signal);
			if (signal?.aborted) throw new Error("Code outline cancelled");
			const sha256 = createHash("sha256").update(bytes).digest("hex");
			const { withParsedCodeOutline } = await import("./code-outline-parser.ts");
			const result = await withParsedCodeOutline(bytes, target, signal, (root, selection, byteLength) => outlineParsedCode(root, {
				filename: target,
				bytes: byteLength,
				language: selection.language,
				grammar: selection.grammar,
				...(params.query === undefined ? {} : { query: params.query }),
				...(params.limit === undefined ? {} : { limit: params.limit }),
				...(signal === undefined ? {} : { signal }),
			}));
			const metadata = (returned: number) => ({
				totalMatches: result.totalMatches, returned,
				hasMore: returned < result.totalMatches, truncated: returned < result.totalMatches,
				language: result.language, grammar: result.grammar, sha256,
			});
			const provenance = `${displayPath(result.path)} · ${result.bytes} bytes · language=${JSON.stringify(result.language)} grammar=${JSON.stringify(result.grammar)} · SHA-256 ${sha256} (computed from bytes read; no external match asserted)`;
			const render = (items: string[]) => {
				const { totalMatches, returned, hasMore, truncated } = metadata(items.length);
				return fenceUntrusted([provenance, `${totalMatches} matching symbols; returned ${returned}; hasMore=${hasMore}; truncated=${truncated}`, ...items].join("\n"));
			};
			const lines: string[] = [];
			let rowBytes = 0;
			for (const symbol of result.symbols) {
				const returned = lines.length + 1;
				// Empty-array JSON already counts both brackets. Add each row and its separator once.
				const candidateBytes = rowBytes + Buffer.byteLength(JSON.stringify(symbol)) + (lines.length ? 1 : 0);
				const envelopeBytes = Buffer.byteLength(JSON.stringify({ symbols: [], ...metadata(returned) }));
				if (envelopeBytes + candidateBytes > CODE_OUTLINE_MAX_STRUCTURED_BYTES) break;
				const line = formatOutlineSymbol(symbol);
				if (Buffer.byteLength(render([...lines, line])) > CODE_OUTLINE_MAX_OUTPUT_BYTES) break;
				lines.push(line);
				rowBytes = candidateBytes;
			}
			const text = render(lines);
			const details: CodeOutlineToolDetails = { symbols: result.symbols.slice(0, lines.length), ...metadata(lines.length) };
			if (signal?.aborted) throw new Error("Code outline cancelled");
			return {
				content: [{ type: "text", text }],
				details,
				structuredContent: details,
			};
		},
	};
}
