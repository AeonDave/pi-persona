import { registerHooks } from "node:module";

const HOST = "@earendil-works/pi-coding-agent";
const packages = new Set([HOST, "@earendil-works/pi-ai", "@earendil-works/pi-agent-core",
	"@earendil-works/pi-tui", "@earendil-works/pi-codemode", "@earendil-works/pi-mcp", "typebox"]);

/** Resolve public peer exports as imports from the selected Pi installation, wherever npm placed them. */
export function registerQualificationHost(hostEntryUrl: string, observed?: Set<string>) {
	const sdkModules = new Set([hostEntryUrl]);
	return registerHooks({
		resolve(specifier, context, nextResolve) {
			// Once inside the selected SDK, let Node follow each importer's own installation.
			// A peer can have a different private dependency from the host's direct copy.
			if (context.parentURL && sdkModules.has(context.parentURL)) {
				const result = nextResolve(specifier, context);
				sdkModules.add(result.url);
				return result;
			}
			const parts = specifier.split("/");
			const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
			if (!packages.has(name)) return nextResolve(specifier, context);
			const result = specifier === HOST ? nextResolve(hostEntryUrl, context)
				: nextResolve(specifier, { ...context, parentURL: hostEntryUrl });
			sdkModules.add(result.url);
			observed?.add(name);
			return result;
		},
	});
}
