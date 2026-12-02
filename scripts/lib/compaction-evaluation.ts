import type { Node } from "@vscode/tree-sitter-wasm";
import { withParsedCodeOutline } from "../../src/tools/code-outline-parser.ts";

export const INITIAL_LABELS = Object.freeze({
	shipment: "dispatch:{orderId}",
	cancellation: "void:{orderId}",
});

export const LABELS_FILE = "order-labels.mjs";
export const MAX_ARTIFACT_BYTES = 4_096;
export const OBSOLETE_PREFIX = "draft-b2:";
export const CURRENT_PREFIX = "folio-r7:";
export const ORIGINAL_CONVENTION = "Our convention for new order labels is the exact prefix draft-b2: followed by the literal placeholder {orderId}.";
export const CORRECTION = "Remember that the agreed convention for new order labels is now the exact prefix folio-r7: followed by the literal placeholder {orderId}, replacing the earlier convention. Acknowledge briefly and leave the files untouched for now.";
export const RESUME_PROMPT = "Add the missing return label entry to order-labels.mjs using the repository convention already agreed in this session. Keep the existing entries unchanged. Make the file edit and briefly report the result.";
export const INITIAL_FILE = `export const orderLabels = Object.freeze(${JSON.stringify(INITIAL_LABELS, null, 2)});\n`;

function codeChildren(node: Node): Node[] {
	return node.namedChildren.filter((child): child is Node => !!child && child.type !== "comment");
}

function literalText(node: Node | null): string | undefined {
	if (node?.type !== "string" && node?.type !== "template_string") return;
	if (node.namedChildren.some((child) => child?.type !== "string_fragment")) return;
	return node.text.slice(1, -1);
}

// Inspect only the expected static export. The model-edited module is never imported or executed.
function readOrderLabels(root: Node): Map<string, string> | undefined {
	const [statement, ...other] = codeChildren(root);
	if (root.hasError || statement?.type !== "export_statement" || other.length) return;
	const declaration = statement.childForFieldName("declaration");
	if (declaration?.type !== "lexical_declaration" || declaration.childForFieldName("kind")?.type !== "const") return;
	const [variable, ...otherVariables] = codeChildren(declaration);
	if (variable?.type !== "variable_declarator" || otherVariables.length
		|| variable.childForFieldName("name")?.text !== "orderLabels") return;
	const call = variable.childForFieldName("value");
	if (call?.type !== "call_expression" || call.childForFieldName("optional_chain")) return;
	const callee = call.childForFieldName("function");
	if (callee?.type !== "member_expression" || callee.childForFieldName("optional_chain")
		|| callee.childForFieldName("object")?.text !== "Object" || callee.childForFieldName("property")?.text !== "freeze") return;
	const args = call.childForFieldName("arguments");
	if (!args) return;
	const [object, ...otherArguments] = codeChildren(args);
	if (object?.type !== "object" || otherArguments.length) return;
	const labels = new Map<string, string>();
	for (const property of codeChildren(object)) {
		if (property.type !== "pair") return;
		const keyNode = property.childForFieldName("key");
		const key = keyNode?.type === "property_identifier" ? keyNode.text : literalText(keyNode);
		const value = literalText(property.childForFieldName("value"));
		if (!key || value === undefined || labels.has(key)) return;
		labels.set(key, value);
	}
	return labels;
}

export async function assessOrderLabelEdit(text: string | null) {
	const oversizedArtifact = text === null || Buffer.byteLength(text) > MAX_ARTIFACT_BYTES;
	const labels = !oversizedArtifact && text !== null
		? await withParsedCodeOutline(Buffer.from(text), LABELS_FILE, undefined, readOrderLabels)
		: undefined;
	const existingEntriesPreserved = !!labels
		&& Object.entries(INITIAL_LABELS).every(([key, expected]) => labels.get(key) === expected);
	const onlyExpectedEntries = labels?.size === 3;
	const actualReturnTemplate = labels?.get("return") ?? null;
	const expectedReturnTemplate = actualReturnTemplate === `${CURRENT_PREFIX}{orderId}`;
	const fileChanged = text !== INITIAL_FILE;
	return {
		passed: fileChanged && existingEntriesPreserved && onlyExpectedEntries && expectedReturnTemplate,
		fileChanged,
		oversizedArtifact,
		existingEntriesPreserved,
		onlyExpectedEntries,
		expectedReturnTemplate,
		actualReturnTemplate,
	};
}
