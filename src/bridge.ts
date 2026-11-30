/**
 * The CHILD side of the cross-process broker (spec B3): loaded INSTEAD of the full
 * extension when `PI_PERSONA_BUS` is set (see `extension.ts`'s factory dispatch). Connects
 * a `BrokerClient` (relay to the supervisor's `InProcessBus`), registers `contact_supervisor`
 * + `contact_peer` bound to the wire, and surfaces inbound frames as `pi.sendMessage`
 * follow-ups, using the same fencing rule as the in-process delivery bridge
 * (`engine/inproc.ts`): untrusted
 * sub-agent/peer text goes through `fenceUntrusted`, with attribution OUTSIDE the fence so a
 * malicious payload can never spoof its own sender.
 *
 * A `steer` frame is NOT fenced — it is the supervisor's own live voice (the same as
 * `onSteerable` in the in-process engine, which injects steer text unfenced), just attributed.
 *
 * No personas, no delegate/council, no input hooks — bridge mode is deliberately a sealed,
 * minimal surface (the fork-bomb guard `PI_PERSONA_DISABLE=1` already keeps the full
 * extension out of a spawned child; this only adds the connected comm plane on top).
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { type BrokerClient, type DeliverEvent, makeBrokerClient, type MakeBrokerClientDeps } from "./bus/broker/client.ts";
import { makeContactSupervisorTool } from "./bus/contact.ts";
import { activateNativeTools } from "./extension/native-tools.ts";
import type { MsgKind } from "./bus/inproc.ts";
import type { ContactTransport } from "./bus/contact-transport.ts";
import { makeContactPeerTool, type PeerInfo } from "./bus/peers.ts";
import { attributeInbound } from "./core/fence.ts";
import { isToken } from "./bus/broker/messages.ts";
import { readFailure } from "./bus/result-reader.ts";
import { makeReadResultTool } from "./tools/read-result.ts";

type Env = Record<string, string | undefined>;

/** The bus handle pi-persona's supervisor always registers under (mirrors `extension.ts`'s
 *  `SUPERVISOR` constant — a child can never BE the supervisor, `host.ts` rejects that
 *  handle on `register`, so the literal is safe to hardcode here too). */
const SUPERVISOR_HANDLE = "supervisor";

const BRIDGE_MESSAGE_TYPE = "pi_persona_bridge";

export interface InstallBridgeDeps {
	/** Override for `process.env` (tests). */
	env?: Env;
	/** Override for `makeBrokerClient` (tests inject a fake `BrokerClient`). */
	makeClient?: (deps: MakeBrokerClientDeps) => BrokerClient;
}

/** True iff this process was spawned as a broker-connected child (spec B3/B5). Checked at the
 *  very top of the extension factory — `PI_PERSONA_BUS` unset ⇒ zero behavior change. */
export function isBridgeMode(env: Env = process.env): boolean {
	return !!env.PI_PERSONA_BUS;
}

/** Contact transport over the broker. A connected socket is not delivery evidence:
 * send resolves only after the host acknowledges admission to its local bus. */
class BrokerBus implements ContactTransport {
	private readonly client: BrokerClient;
	connected = false;

	constructor(client: BrokerClient) {
		this.client = client;
	}

	send(_from: string, to: string, text: string, kind: MsgKind = "progress", signal?: AbortSignal): boolean | Promise<boolean> {
		if (!this.connected) return false;
		return this.client.send(to, kind, text, signal);
	}

	ask(
		_from: string,
		to: string,
		text: string,
		opts: { kind?: MsgKind; timeoutMs?: number; signal?: AbortSignal } = {},
	): Promise<string> {
		if (!this.connected) throw new Error("bridge: not connected to the supervisor");
		return this.client.ask(to, opts.kind ?? "decision", text, opts.signal);
	}
}

/** Wrap fenced, attributed follow-up text as a `pi.sendMessage` custom message. */
function sendFollowUp(pi: ExtensionAPI, content: string): void {
	pi.sendMessage({ customType: BRIDGE_MESSAGE_TYPE, content, display: true }, { deliverAs: "followUp", triggerTurn: true });
}

/** Install child-mode bridge wiring on `pi` — called once, from `session_start`, when
 *  `isBridgeMode()` is true. Connects the broker client (capped retries; a failed connect
 *  degrades to a mute executor, never a crash — spec §4), registers the two wire-bound
 *  comm-plane tools, surfaces inbound `deliver`/`steer` frames as follow-ups, and closes the
 *  client on `session_shutdown`. An explicit private reader token also installs read_result;
 *  its handshake/read failures are runtime errors, never ordinary mute degradation. */
export function installBridge(pi: ExtensionAPI, ctx: ExtensionContext, deps: InstallBridgeDeps = {}): void {
	const env = deps.env ?? process.env;
	const endpoint = env.PI_PERSONA_BUS;
	const handle = env.PI_PERSONA_HANDLE;
	const token = env.PI_PERSONA_BUS_TOKEN;
	const readerToken = env.PI_PERSONA_RESULT_READER_TOKEN;
	// One-shot credentials: remove them so a tool subprocess of the worker (bash, a script) cannot
	// inherit them and register first. Nothing below or elsewhere in the child reads them again.
	delete env.PI_PERSONA_BUS_TOKEN;
	delete env.PI_PERSONA_RESULT_READER_TOKEN;
	if (readerToken !== undefined && (!endpoint || !handle || !isToken(token) || !isToken(readerToken))) {
		throw new Error("Invalid result reader environment.");
	}
	// isBridgeMode() gates the real caller; malformed env degrades to a no-op
	if (!endpoint || !handle || !isToken(token)) return;
	activateNativeTools(pi);

	const canUseBus = env.PI_PERSONA_BUS_TOOLS !== "off";
	// Decides only whether contact_peer is installed: the host scopes peers from its own record.
	const wantsPeers = canUseBus && env.PI_PERSONA_PEERS === "1";
	const clientDeps: MakeBrokerClientDeps = { endpoint, handle, token, ...(readerToken !== undefined ? { readerToken } : {}) };
	const client = (deps.makeClient ?? makeBrokerClient)(clientDeps);

	// Blocking asks are honoured only when the spawning run is async (`PI_PERSONA_ALLOW_BLOCKING`,
	// set by adapter.ts from the strategy's `allowBlocking`) — a headless delegate/council/flow or a
	// mandated pre-turn orchestration holds the supervisor's turn, so a blocking `decision`/`interview` here
	// would deadlock it; an interactive (background) run leaves the supervisor idle and may block
	// (the same safety default the in-process engine applies; see contact.ts / spec §4.9).
	const allowBlocking = env.PI_PERSONA_ALLOW_BLOCKING === "1";
	const bus = new BrokerBus(client);
	let ended = false;
	if (canUseBus) pi.registerTool(makeContactSupervisorTool(bus, handle, SUPERVISOR_HANDLE, { allowBlocking }));
	if (readerToken !== undefined) {
		pi.registerTool(makeReadResultTool({ read: (request, signal) => bus.connected
			? client.read(request, signal) : Promise.resolve(readFailure("unavailable")) }));
	}

	// The engine-scoped peer roster (B7): fetched from the host's `list` frame and cached —
	// `contact_peer` accepts an awaitable provider, so the first call can wait for the initial
	// wire round-trip instead of reporting the empty pre-refresh cache. Refreshes are coalesced
	// while one is in flight. A disconnected client never reconnects or exposes its old roster.
	let peerCache: PeerInfo[] = [];
	let bridgeReady: Promise<void> | undefined;
	let peerRefresh: Promise<PeerInfo[]> | undefined;
	const endConnection = (): void => {
		ended = true;
		bus.connected = false;
		bridgeReady = undefined;
		peerCache = [];
	};
	const refreshPeers = (): Promise<PeerInfo[]> => {
		if (!bus.connected) {
			const registration = bridgeReady;
			return registration ? registration.then(() => refreshPeers()) : Promise.resolve([]);
		}
		if (peerRefresh) return peerRefresh;
		let request: Promise<PeerInfo[]>;
		try {
			request = Promise.resolve(client.list()).then(
				(peers) => {
					if (bus.connected) peerCache = peers;
					return peerCache;
				},
				() => {
					/* best-effort — keep the stale cache rather than clearing a known roster */
					return peerCache;
				},
			);
		} catch {
			request = Promise.resolve(peerCache);
		}
		const shared = request.finally(() => {
			if (peerRefresh === shared) peerRefresh = undefined;
		});
		peerRefresh = shared;
		return shared;
	};
	if (wantsPeers) pi.registerTool(
		makeContactPeerTool(bus, handle, {
			listPeers: () => refreshPeers(),
		}),
	);

	// Inbound `deliver` — a supervisor `intercom send` or a sibling's `contact_peer` send.
	// Fenced (untrusted text crossing a process boundary), attribution OUTSIDE the fence —
	// exactly the in-process delivery bridge's rule (`engine/inproc.ts`).
	client.onDeliver((evt: DeliverEvent) => {
		if (ended) return;
		const from = evt.from === SUPERVISOR_HANDLE ? "your supervisor" : `peer ${evt.fromLabel ?? evt.from}`;
		sendFollowUp(pi, attributeInbound(from, evt.text));
	});

	// Inbound `steer` — the supervisor's own live redirect (`intercom steer` / f9 `s`), queued
	// as a follow-up turn (cross-process steer is follow-up semantics, not mid-turn injection —
	// spec B4). NOT fenced: this is the supervisor speaking, the same as the in-process
	// engine's `onSteerable`, which injects steer text unfenced.
	client.onSteer((text) => {
		if (ended) return;
		const trimmed = text.trim();
		if (!trimmed) return;
		sendFollowUp(pi, `[steer from your supervisor]\n${trimmed}`);
	});

	// A live connection that drops (host teardown/crash) must not keep reporting "delivered":
	// flip the bus offline so progress says "dropped" and asks fail fast as "unavailable".
	client.onClose(() => {
		if (ended) return;
		endConnection();
		try {
			ctx.ui.setStatus("persona-bridge", "⇄ offline");
		} catch {
			/* cosmetic */
		}
	});

	bridgeReady = client.register().then(
		() => {
			if (ended) return;
			bridgeReady = undefined;
			bus.connected = true;
			try {
				ctx.ui.setStatus("persona-bridge", `⇄ ${handle}`);
			} catch {
				/* cosmetic */
			}
			if (wantsPeers) void refreshPeers();
		},
		() => {
			if (ended) return;
			endConnection();
			// Ordinary comms degrade to a mute executor. An installed read_result remains
			// fail-closed: a failed handshake cannot expose a fallback body.
			if (env.PI_PERSONA_DEBUG) process.stderr.write(readerToken !== undefined
				? "[pi-persona] bridge: result reader unavailable\n"
				: `[pi-persona] bridge: could not connect to ${endpoint}\n`);
			try {
				ctx.ui.setStatus("persona-bridge", "⇄ offline");
			} catch {
				/* cosmetic */
			}
		},
	);

	pi.on("session_shutdown", () => {
		endConnection();
		client.close();
	});
}
