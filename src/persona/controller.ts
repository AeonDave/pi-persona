/**
 * PersonaController — applies a persona to the host session and restores
 * baselines symmetrically. Drives an injected `PersonaHost` (a subset of the Pi
 * ExtensionAPI) so the snapshot/restore discipline is unit-testable.
 *
 * Invariants (lose-nothing): model/thinking baseline is snapshotted ONCE on the
 * first override and restored when a later persona omits the axis; a
 * declared-but-unavailable model/invalid thinking keeps the current value with
 * no override and no restore. Tool transitions undo the previous persona's
 * changes to the active loadout before applying a new policy.
 */

import { type CapabilityPermissions, type EffectiveCapabilities, canCallTool, resolveCapabilities } from "../core/capabilities.ts";
import { sanitizeStatusLabel } from "../core/display-label.ts";
import { isThinkingLevel, type ThinkingLevel } from "../core/types.ts";
import { type GateResult, gateToolCall } from "./gating.ts";
import { composeSystemPrompt, type Persona } from "./persona.ts";

/** Opaque model handle — the controller does not care about its internals. */
export interface ModelHandle {
	provider: string;
	id: string;
}

/** The minimal host surface the controller drives (a subset of ExtensionAPI). */
export interface PersonaHost {
	allToolNames(): string[];
	activeToolNames(): string[];
	knownAgents(): string[];
	setActiveTools(names: string[]): void;
	getThinkingLevel(): ThinkingLevel;
	setThinkingLevel(level: ThinkingLevel): void;
	getModel(): ModelHandle | undefined;
	findModel(ref: string): ModelHandle | undefined;
	setModel(model: ModelHandle): void | boolean | Promise<void | boolean>;
	setStatus(text: string | undefined): void;
	/** Optional: a declared-but-unavailable model/thinking would otherwise fail silently. */
	warn?(message: string): void;
}

export class PersonaController {
	private active: Persona | undefined;
	private toolOverride: { removed: string[]; added: ReadonlySet<string> } | undefined;
	private baselineModel: ModelHandle | undefined;
	private modelOverridden = false;
	private baselineThinking: ThinkingLevel | undefined;
	private thinkingOverridden = false;

	private readonly host: PersonaHost;
	private readonly delegateDefaultAllow: boolean;
	private caps: EffectiveCapabilities | undefined;
	private transitions: Promise<unknown> = Promise.resolve();
	private generation = 0;

	constructor(host: PersonaHost, delegateDefaultAllow = true) {
		this.host = host;
		this.delegateDefaultAllow = delegateDefaultAllow;
	}

	get activePersona(): Persona | undefined {
		return this.active;
	}

	async activate(persona: Persona): Promise<void> {
		await this.transition(() => persona);
	}

	async deactivate(): Promise<void> {
		await this.transition(() => undefined);
	}

	/** Resolve a choice at its turn, then keep host changes and their session commit together.
	 * Startup, explicit selection and cycling share this line; a failed commit never wedges it. */
	transition(select: () => Persona | undefined, complete?: (persona: Persona | undefined) => void | Promise<void>): Promise<boolean> {
		const generation = this.generation;
		const current = (): boolean => generation === this.generation;
		const next = this.transitions.then(async () => {
			if (!current()) return false;
			const persona = select();
			this.active = persona;
			this.caps = persona ? this.resolveCaps(persona) : undefined;
			this.host.setStatus(persona ? sanitizeStatusLabel(persona.label, persona.name) : undefined);
			if (persona) {
				await this.applyModel(persona);
				if (!current()) return false;
				this.applyThinking(persona);
				this.applyTools(persona);
			} else {
				this.restoreTools();
				await this.restoreModel();
				if (!current()) return false;
				this.restoreThinking();
			}
			await complete?.(persona);
			return current();
		});
		this.transitions = next.catch(() => {});
		return next;
	}

	/** A host model call already underway cannot be cancelled; revoke all remaining work and commits. */
	cancelTransitions(): void {
		this.generation++;
	}

	/** Restore active tools before Pi snapshots the loadout during a host reload. */
	restoreTools(): void {
		if (!this.toolOverride) return;
		this.host.setActiveTools(this.toolsWithoutPersona());
		this.toolOverride = undefined;
	}

	/** For the `before_agent_start` hook: the persona-composed prompt, or undefined.
	 *  `spine` is the session's shared behavioral layer (docs/SPINE.md) — a persona-less
	 *  turn returns undefined and the hook applies the layer itself. */
	composePrompt(base: string, spine?: string): string | undefined {
		return this.active ? composeSystemPrompt(base, this.active, spine) : undefined;
	}

	/** For the `tool_call` hook: a block result, or undefined to allow. */
	gate(toolName: string, input: unknown): GateResult | undefined {
		return this.active && this.caps ? gateToolCall(this.caps, this.active.label, toolName, input) : undefined;
	}

	/** The active persona's resolved capabilities (for diagnostics / `/doctor`). */
	get capabilities(): EffectiveCapabilities | undefined {
		return this.caps;
	}

	private resolveCaps(persona: Persona): EffectiveCapabilities {
		const permissions: CapabilityPermissions = {};
		if (persona.tools) permissions.tools = persona.tools;
		if (persona.delegate) permissions.delegate = persona.delegate;
		return resolveCapabilities({
			allToolNames: this.host.allToolNames(),
			knownAgents: this.host.knownAgents(),
			permissions,
			delegateDefaultAllow: this.delegateDefaultAllow,
		});
	}

	private async applyModel(persona: Persona): Promise<void> {
		if (persona.model) {
			const model = this.host.findModel(persona.model);
			if (model) {
				const firstOverride = !this.modelOverridden;
				if (firstOverride) {
					this.baselineModel = this.host.getModel();
					this.modelOverridden = true;
				}
				const applied = await this.host.setModel(model);
				if (applied === false) {
					// Pi's setModel returns false when the provider has no configured auth. Do not
					// leave a phantom override behind: a later persona or deactivation must not
					// restore a baseline for a model that never became active.
					if (firstOverride) {
						this.modelOverridden = false;
						this.baselineModel = undefined;
					}
					this.host.warn?.(
						`persona "${persona.name}" declared model "${persona.model}" but provider authentication is not configured; keeping the current model`,
					);
				}
			} else {
				this.host.warn?.(
					`persona "${persona.name}" declared model "${persona.model}" which is not configured; keeping the current model`,
				);
			}
		} else {
			await this.restoreModel();
		}
	}

	private async restoreModel(): Promise<void> {
		if (!this.modelOverridden) return;
		this.modelOverridden = false;
		const baseline = this.baselineModel;
		this.baselineModel = undefined;
		if (baseline) await this.host.setModel(baseline);
	}

	private applyThinking(persona: Persona): void {
		if (persona.thinking !== undefined) {
			if (isThinkingLevel(persona.thinking)) {
				if (!this.thinkingOverridden) {
					this.baselineThinking = this.host.getThinkingLevel();
					this.thinkingOverridden = true;
				}
				this.host.setThinkingLevel(persona.thinking);
			}
			// declared-but-invalid → keep current (no override, no restore)
		} else {
			this.restoreThinking();
		}
	}

	private restoreThinking(): void {
		if (!this.thinkingOverridden) return;
		this.thinkingOverridden = false;
		const baseline = this.baselineThinking;
		this.baselineThinking = undefined;
		if (baseline) this.host.setThinkingLevel(baseline);
	}

	private applyTools(persona: Persona): void {
		const caps = this.caps;
		if (!persona.tools || !caps) {
			this.restoreTools();
			return;
		}
		const baseline = new Set(this.toolsWithoutPersona());
		// An explicit allowlist can select registered tools and keeps the delegate exception.
		// A denylist alone only subtracts from the loadout the host actually activated.
		const selected = persona.tools.allow !== undefined
			? [...caps.tools]
			: [...baseline].filter((name) => canCallTool(caps, name));
		this.host.setActiveTools(selected);
		const applied = new Set(this.host.activeToolNames());
		this.toolOverride = {
			removed: [...baseline].filter((name) => !applied.has(name)),
			added: new Set([...applied].filter((name) => !baseline.has(name))),
		};
	}

	private toolsWithoutPersona(): string[] {
		const active = this.host.activeToolNames();
		const override = this.toolOverride;
		if (!override) return active;
		// Start from the live loadout so later host changes, such as MCP registrations, survive.
		return [...new Set([...active.filter((name) => !override.added.has(name)), ...override.removed])];
	}
}
