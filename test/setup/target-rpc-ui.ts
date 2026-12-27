import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";

export function rpcUI(): ExtensionUIContext {
	const noop = () => {};
	const noAnswer = async () => undefined;
	return {
		select: noAnswer, confirm: async () => false, input: noAnswer, notify: noop, onTerminalInput: () => noop,
		setStatus: noop, setWorkingMessage: noop, setWorkingVisible: noop, setWorkingIndicator: noop,
		setHiddenThinkingLabel: noop, setWidget: noop, setFooter: noop, setHeader: noop, setTitle: noop,
		custom: async <T>() => undefined as T, pasteToEditor: noop, setEditorText: noop, getEditorText: () => "",
		editor: noAnswer, addAutocompleteProvider: noop, setEditorComponent: noop, getEditorComponent: () => undefined,
		theme: {} as ExtensionUIContext["theme"], getAllThemes: () => [], getTheme: () => undefined,
		setTheme: () => ({ success: true }), getToolsExpanded: () => false, setToolsExpanded: noop,
	};
}
