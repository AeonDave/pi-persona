/**
 * The single Markdown + YAML-frontmatter engine for pi-persona.
 *
 * Pure module — no Pi imports. Used by personas, agents, chains, and any other
 * frontmatter-bearing file. The YAML is a deliberate SUBSET (not a full engine):
 * top-level `key: value` scalars, inline `[a, b]` and block (`- a`) lists, and one
 * level of nested maps (for `delegate`/`tools` allow/deny). Coercion helpers turn
 * raw values into the typed shapes the rest of the system expects.
 */

import { MAX_DISPLAY_LABEL_CHARS, sanitizeStatusLabel } from "./display-label.ts";
import type { Permission } from "./permissions.ts";

// --------------------------------------------------------------------------
// Frontmatter split
// --------------------------------------------------------------------------

/** The closing fence is `---` then only spaces/tabs to end of line (`---junk` is content). The
 *  immediate-close alternative comes first so an empty block ends at ITS fence, not at a later rule. */
const FRONTMATTER = /^---[ \t]*\r?\n(?:---[ \t]*(?:\r?\n|$)|([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$))([\s\S]*)$/;

/** Split `---\nfrontmatter\n---\nbody`. Missing frontmatter → all body. */
export function splitFrontmatter(content: string): { frontmatter: string; body: string } {
	const normalized = content.replace(/^﻿/, "");
	const match = normalized.match(FRONTMATTER);
	if (!match) return { frontmatter: "", body: normalized.trim() };
	return { frontmatter: match[1] ?? "", body: (match[2] ?? "").trim() };
}

// --------------------------------------------------------------------------
// Minimal YAML-subset parser
// --------------------------------------------------------------------------

/** Strip a trailing `# comment` that is not inside quotes. */
function stripComment(line: string): string {
	let inSingle = false;
	let inDouble = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (c === "'" && !inDouble) inSingle = !inSingle;
		else if (c === '"' && !inSingle) inDouble = !inDouble;
		else if (c === "#" && !inSingle && !inDouble && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
			return line.slice(0, i);
		}
	}
	return line;
}

function unquote(value: string): string {
	const v = value.trim();
	if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
		return v.slice(1, -1);
	}
	return v;
}

/** Split on top-level commas only — commas inside `[...]`/`{...}` OR inside a quoted
 *  string (`"a, b"` / `'a, b'`) are left intact. Quote-aware so an inline map value like
 *  `role: "injection, authz, secrets"` isn't shredded at every comma. */
function splitTopLevel(s: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let start = 0;
	let inSingle = false;
	let inDouble = false;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === "'" && !inDouble) inSingle = !inSingle;
		else if (c === '"' && !inSingle) inDouble = !inDouble;
		else if (inSingle || inDouble) continue; // inside a string: ignore brackets/commas
		else if (c === "[" || c === "{") depth++;
		else if (c === "]" || c === "}") depth--;
		else if (c === "," && depth === 0) {
			out.push(s.slice(start, i));
			start = i + 1;
		}
	}
	out.push(s.slice(start));
	return out.map((x) => x.trim()).filter((x) => x.length > 0);
}

/** Parse a scalar, inline list (`[a, b]`), or inline flow map (`{ k: v }`). */
function parseValue(raw: string, nestedLists?: Set<unknown[]>): string | string[] | boolean | number | Record<string, unknown> {
	const v = raw.trim();
	if (v.startsWith("[") && v.endsWith("]")) {
		const inner = v.slice(1, -1).trim();
		if (inner === "") return [];
		const items = splitTopLevel(inner);
		const list = items.map(unquote).filter(s => s.length > 0);
		// Native loading keeps list items as literal strings. A draft can ask
		// which lists contained unquoted collections before that distinction is lost.
		if (nestedLists && items.some(item => item.startsWith("[") || item.startsWith("{"))) nestedLists.add(list);
		return list;
	}
	if (v.startsWith("{") && v.endsWith("}")) {
		const inner = v.slice(1, -1).trim();
		const obj: Record<string, unknown> = {};
		if (inner === "") return obj;
		for (const pair of splitTopLevel(inner)) {
			const ci = pair.indexOf(":");
			if (ci < 0) continue;
			obj[unquote(pair.slice(0, ci).trim())] = parseValue(pair.slice(ci + 1).trim(), nestedLists);
		}
		return obj;
	}
	if (v === "true") return true;
	if (v === "false") return false;
	if (/^-?\d+(?:\.\d+)?$/.test(v)) return Number(v);
	return unquote(v);
}

/** A YAML block-scalar header (`|`, `>` + optional chomping/indent). The subset has no block scalars:
 *  parsing one would promote its indented continuation lines to top-level keys. */
const BLOCK_SCALAR = /^[|>][+\-\d]*$/;

function rejectBlockScalar(key: string, value: string): void {
	if (BLOCK_SCALAR.test(value)) throw new Error(`unsupported block scalar "${value}" for "${key}" — use a single-line value`);
}

interface Frame {
	indent: number;
	container: Record<string, unknown>;
	/** When this frame was opened by `key:` with no value, the parent + key so a
	 *  following `- item` line can convert it to an array. */
	selfKey?: string;
	parent?: Record<string, unknown>;
	listArr?: unknown[];
}

/** Parse the YAML subset (see module doc) into a plain object. */
export function parseYamlSubset(src: string, nestedLists?: Set<unknown[]>): Record<string, unknown> {
	const root: Record<string, unknown> = {};
	const stack: Frame[] = [{ indent: -1, container: root }];

	for (const rawLine of src.split(/\r?\n/)) {
		const line = stripComment(rawLine);
		if (line.trim() === "") continue;
		const indent = line.length - line.trimStart().length;
		const content = line.trim();

		// A `- item` may sit at the SAME indent as the `key:` it belongs to, so only a
		// strictly smaller indent closes that frame; key lines still close on equal indent.
		const isItem = content.startsWith("- ") || content === "-";
		while (stack.length > 1) {
			const frameIndent = stack[stack.length - 1]!.indent;
			if (isItem ? indent < frameIndent : indent <= frameIndent) stack.pop();
			else break;
		}
		const top = stack[stack.length - 1]!;

		if (isItem) {
			// Block list item under the current `key:` frame.
			const itemRaw = content === "-" ? "" : content.slice(2);
			rejectBlockScalar("- item", itemRaw.trim());
			if (!top.listArr) {
				top.listArr = [];
				if (top.parent && top.selfKey) top.parent[top.selfKey] = top.listArr;
			}
			top.listArr.push(parseValue(itemRaw, nestedLists));
			continue;
		}

		const colon = content.indexOf(":");
		if (colon < 0) continue; // not a key line — ignore
		const key = content.slice(0, colon).trim();
		const rest = content.slice(colon + 1).trim();

		if (rest === "") {
			// Open a nested container (map by default; becomes a list if `- ` follows).
			const child: Record<string, unknown> = {};
			top.container[key] = child;
			stack.push({ indent, container: child, selfKey: key, parent: top.container });
		} else {
			rejectBlockScalar(key, rest);
			top.container[key] = parseValue(rest, nestedLists);
		}
	}

	return root;
}

// --------------------------------------------------------------------------
// Coercion helpers
// --------------------------------------------------------------------------

/** Coerce a value to a string[] (array, or comma-separated scalar). Empty → undefined. */
export function asStringArray(value: unknown): string[] | undefined {
	if (Array.isArray(value)) return value.map((v) => String(v)).filter((s) => s.length > 0);
	if (typeof value === "string" && value.trim().length > 0) {
		return value
			.split(",")
			.map((s) => s.trim())
			.filter((s) => s.length > 0);
	}
	return undefined;
}

/** Coerce a value to a `Permission`. A bare list/scalar is the `allow` shorthand. */
export function asPermission(value: unknown): Permission | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		const allow = asStringArray(value);
		return allow ? { allow } : undefined;
	}
	const obj = value as Record<string, unknown>;
	const allow = asStringArray(obj.allow);
	const deny = asStringArray(obj.deny);
	if (allow === undefined && deny === undefined) return undefined;
	const perm: Permission = {};
	if (allow !== undefined) perm.allow = allow;
	if (deny !== undefined) perm.deny = deny;
	return perm;
}

/** A definition-file name/label is project data that reaches notifications and `/doctor`: one folded,
 *  bounded line with no terminal control sequences. Absent or reduced to nothing ⇒ `""`. */
export function sanitizedLabel(value: unknown): string {
	if (typeof value !== "string") return "";
	// The sanitizer substitutes its fallback for a value that reduces to nothing: two fallbacks tell that apart.
	const safe = sanitizeStatusLabel(value, "?", MAX_DISPLAY_LABEL_CHARS);
	return safe === sanitizeStatusLabel(value, "!", MAX_DISPLAY_LABEL_CHARS) ? safe : "";
}

/** Coerce a value to a boolean (real booleans or the strings `"true"`/`"false"`). */
export function asBoolean(value: unknown): boolean | undefined {
	if (typeof value === "boolean") return value;
	if (value === "true") return true;
	if (value === "false") return false;
	return undefined;
}
