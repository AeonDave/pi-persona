import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ModelCostMetadata } from "../core/model-tier.ts";

// The host's model-level availability snapshot, plus the exact active model. A provider's
// credentials do not grant every model in its catalog. Extension-native bridges can be
// absent from an auth snapshot: restore only their explicit registered model lists in that
// case, never every inherited model under their provider id.
export function configuredModels(ctx: ExtensionContext): ModelCostMetadata[] {
	const reg = ctx.modelRegistry;
	const all = reg.getAll();
	const available = reg.getAvailable();
	const byRef = new Map(available.map((m) => [`${m.provider}\0${m.id}`, m]));
	if (ctx.model) byRef.set(`${ctx.model.provider}\0${ctx.model.id}`, ctx.model);
	const availableProviders = new Set(available.map((m) => m.provider));
	const declaredRefs = new Set<string>();
	const registered = reg.getRegisteredProviderIds();
	for (const provider of registered) {
		// A populated snapshot can intentionally exclude individual models for this credential.
		if (availableProviders.has(provider)) continue;
		let native: ReturnType<typeof reg.getRegisteredNativeProvider>;
		try {
			native = reg.getRegisteredNativeProvider(provider);
			// An empty credential-filtered list is authoritative too; it need not be a stale snapshot.
			if (reg.getProvider(provider)?.filterModels || native?.filterModels) continue;
		} catch { continue; }
		try {
			const models = reg.getRegisteredProviderConfig(provider)?.models;
			if (Array.isArray(models)) {
				for (const model of models) {
					if ((model.type === undefined || model.type === "chat") && typeof model.id === "string") declaredRefs.add(`${provider}\0${model.id}`);
				}
			}
		} catch { /* one broken extension's metadata must not hide other providers */ }
		try {
			const models = native?.getModels();
			if (Array.isArray(models)) {
				for (const model of models) {
					if (model.provider === provider && typeof model.id === "string") declaredRefs.add(`${provider}\0${model.id}`);
				}
			}
		} catch { /* a native catalog may be temporarily unavailable */ }
	}
	for (const model of all) {
		const ref = `${model.provider}\0${model.id}`;
		if (declaredRefs.has(ref)) byRef.set(ref, model);
	}
	return [...byRef.values()];
}
