/**
 * Broker host — the supervisor-side relay (spec B2): listens on the session-scoped
 * endpoint (`paths.ts`) and RELAYS every connected client's frames into (and out of) the
 * local `InProcessBus`, so a remote (child-process) participant is indistinguishable from
 * an in-process one to the rest of pi-persona (intercom, idle notifier, f9, peek, …) —
 * the "same surface" promise `bus/inproc.ts`'s header makes, kept literally.
 *
 * Inbound (client → bus): `register` proxies `bus.register(handle)` only for a handle the
 * supervisor `expect()`ed, against the one-shot token minted for that spawn (a client claiming
 * the reserved `supervisorHandle` is rejected — the in-process supervisor never dials in,
 * so a remote impersonating it would hijack the supervisor's own inbox). The child's label, run
 * group and peer opt-in come from that `expect()` record, never the wire. `send` reaches the
 * supervisor, or a same-run peer with one-way `progress` when this child opted into peers; it
 * becomes `bus.send`, or — when `expectsReply` — `bus.ask` run ON BEHALF of the remote sender (the
 * bus mints its own ask id; the host correlates it back to the client's `msgId` via the
 * settled promise, so an eventual `bus.reply`/local answer produces a `replied` frame);
 * `cancel` aborts only the ask owned by that same socket; `list` answers a `peers` frame scoped to
 * the caller's own run (B7); `bye`/socket close proxies `bus.unregister`.
 * There is deliberately no client `reply` frame: asks flow child → supervisor only and the
 * supervisor answers locally, so a wire answer could only forge a reply to a sibling's ask.
 *
 * Outbound (bus → client): one `bus.onMessage` subscription drains (`bus.takeWhere`,
 * mirroring the in-process delivery bridge in `engine/inproc.ts`) any envelope addressed
 * to a connected remote handle — both kinds, since the host is that handle's ONLY
 * consumer — and forwards it as a `deliver` frame.
 *
 * The supervisor is always the sole host (spec B1). Cross-process safety uses POSIX stale-socket reclaim
 * before `listen` (unlink only a socket that is provably not connectable), a permanent
 * `error` sink on every server/socket, `server.unref()` so the host never keeps Pi alive,
 * idempotent teardown.
 */

import { chmodSync, existsSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import nodeNet from "node:net";
import type net from "node:net";

import { createFrameReader, encodeFrame, MAX_CLIENT_FRAME_BYTES } from "./framing.ts";
import { type Frame, isFrame, isToken } from "./messages.ts";
import { reclaimStaleSocket } from "../endpoint.ts";
import type { InProcessBus } from "../inproc.ts";

export interface BrokerHost {
	endpoint: string;
	close(): Promise<void>;
	connectedHandles(): string[];
	/** Pushes a `steer` frame directly to a connected handle (spec B4) — the supervisor's own
	 *  live voice, NOT a bus envelope (it bypasses `bus.send`/the outbound drain entirely, so
	 *  it can't be mistaken for a peer/child message on the wire). Returns false (a harmless
	 *  no-op, mirrors `InProcessBus.reply`'s unknown-id return) when the handle is not
	 *  currently connected AND is not `expect()`ed — e.g. a typo, already forgotten, or a
	 *  child whose connection closed (it never reconnects). A handle `expect()`ed during
	 *  spawn-before-connect buffers the steer and still returns true, up to
	 *  `MAX_PENDING_STEERS` (then false); the buffer flushes when the child registers. */
	steer(handle: string, text: string): boolean;
	/** Mark `handle` as a child that is about to connect (adapter pre-register): only an
	 *  expected handle presenting `info.token` may register, once. A steer to an
	 *  expected-but-not-yet-connected handle is buffered rather than reported as lost. */
	expect(handle: string, info: ExpectedChild): void;
	/** Drop expectation + any buffered steers (adapter unregister / spawn failure). */
	forget(handle: string): void;
}

/** What the supervisor records for a child it is about to spawn: the 64-hex one-shot
 *  registration token, and the identity the host vouches for (display label, run group,
 *  peer opt-in). */
export interface ExpectedChild {
	token: string;
	label?: string;
	group?: string;
	peers?: boolean;
}

type PeerEntry = { handle: string; label: string };

export interface StartBrokerHostDeps {
	bus: InProcessBus;
	/** Reserved — `register{handle: supervisorHandle}` from a client is rejected. */
	supervisorHandle: string;
	endpoint: string;
	/** Injected transport (tests use a paired in-memory fake); defaults to real `node:net`. */
	net?: typeof import("node:net");
}

/** The one reason every failed registration gets, so a probe learns nothing about which
 *  handles exist or are connected. */
const AUTH_FAILED = "authentication failed";

/** Per-handle cap on steers buffered while a spawned child has not registered yet. */
export const MAX_PENDING_STEERS = 16;

type ListenAttempt = { server: net.Server } | { code: string };

/** One bind attempt on a fresh server; a server that failed to listen is not reused.
 *  Wires the connection handler before `listen()` so no
 *  connection can race the handler being attached. On success: permanent error sink + unref. */
function attemptListen(netImpl: typeof import("node:net"), endpoint: string, onConnection: (socket: net.Socket) => void): Promise<ListenAttempt> {
	return new Promise((resolve) => {
		const server = netImpl.createServer();
		server.on("connection", onConnection);
		const onError = (err: NodeJS.ErrnoException): void => {
			server.removeListener("listening", onListening);
			try {
				server.close();
			} catch {
				/* ignore */
			}
			resolve({ code: err.code ?? "EUNKNOWN" });
		};
		const onListening = (): void => {
			server.removeListener("error", onError);
			server.on("error", () => {
				/* permanent sink: a late server error must never crash the host */
			});
			server.unref();
			resolve({ server });
		};
		server.once("error", onError);
		server.once("listening", onListening);
		try {
			server.listen(endpoint);
		} catch (err) {
			resolve({ code: (err as NodeJS.ErrnoException).code ?? "EUNKNOWN" });
		}
	});
}

/** Bind `endpoint`, reclaiming a stale POSIX socket file once; the supervisor is the sole host. */
async function bindServer(netImpl: typeof import("node:net"), endpoint: string, onConnection: (socket: net.Socket) => void): Promise<net.Server> {
	let attempt = await attemptListen(netImpl, endpoint, onConnection);
	if (
		!("server" in attempt) &&
		attempt.code === "EADDRINUSE" &&
		process.platform !== "win32" &&
		await reclaimStaleSocket(netImpl, endpoint)
	) {
		attempt = await attemptListen(netImpl, endpoint, onConnection);
	}
	if (!("server" in attempt)) {
		throw new Error(`broker host: failed to listen on ${endpoint} (${attempt.code})`);
	}
	return attempt.server;
}

export async function startBrokerHost(deps: StartBrokerHostDeps): Promise<BrokerHost> {
	const netImpl = deps.net ?? nodeNet;
	const bus = deps.bus;

	const connections = new Map<string, { write: (frame: Frame) => void }>();
	const sockets = new Set<net.Socket>();
	/** `token` is cleared once consumed by a successful registration. */
	type Expected = { token: Buffer | undefined; label: string; group: string; peers: boolean };
	const expected = new Map<string, Expected>();
	const pendingSteer = new Map<string, string[]>();
	let closed = false;

	function dropExpected(handle: string): void {
		expected.get(handle)?.token?.fill(0);
		expected.delete(handle);
	}

	function flushPendingSteer(handle: string): void {
		const conn = connections.get(handle);
		const queued = pendingSteer.get(handle);
		if (!conn || !queued) return;
		pendingSteer.delete(handle);
		for (const text of queued) conn.write({ t: "steer", text });
	}

	function unregisterConnection(handle: string): void {
		if (!connections.delete(handle)) return;
		// Handles are minted per spawn and a client never reconnects, so a departed child is
		// gone for good: a later steer must report undelivered instead of buffering forever.
		dropExpected(handle);
		pendingSteer.delete(handle);
		bus.unregister(handle);
	}

	/** `self`'s own run's opted-in peers — empty unless `self` opted in too. */
	function peersOf(self: string): PeerEntry[] {
		const me = expected.get(self);
		if (!me?.peers) return [];
		return [...expected.entries()]
			.filter(([handle, e]) => e.peers && e.group === me.group && handle !== self)
			.map(([handle, e]) => ({ handle, label: e.label }));
	}

	/** Forward every queued envelope addressed to `handle` as a `deliver` frame — both
	 *  kinds, blocking ask included (the host is this handle's only consumer). */
	function drain(handle: string): void {
		const conn = connections.get(handle);
		if (!conn) return;
		for (const env of bus.takeWhere(handle, () => true)) {
			const fromLabel = expected.get(env.from)?.label ?? env.fromLabel;
			conn.write({
				t: "deliver",
				from: env.from,
				kind: env.kind,
				text: env.text,
				msgId: env.id,
				expectsReply: env.expectsReply,
				...(fromLabel ? { fromLabel } : {}),
			});
		}
	}

	function handleConnection(socket: net.Socket): void {
		sockets.add(socket);
		let handle: string | undefined;
		const pendingAsks = new Map<string, AbortController>();
		let ended = false;

		const write = (frame: Frame): void => {
			try {
				socket.write(encodeFrame(frame));
			} catch {
				/* peer went away mid-write */
			}
		};
		/** This connection's identity in `connections` — compared on cleanup so a socket only
		 *  ever tears down a registration it still OWNS. */
		const conn = { write };

		const cleanup = (): void => {
			if (ended) return;
			ended = true;
			for (const ac of pendingAsks.values()) ac.abort();
			pendingAsks.clear();
			// `bye` releases the handle while `handle` stays set (the socket's own `close`
			// runs cleanup again, asynchronously); by then another connection may legitimately
			// have claimed the freed handle, and unregistering blind would kill ITS live entry.
			if (handle && connections.get(handle) === conn) unregisterConnection(handle);
		};
		const forgetAsk = (msgId: string, ac: AbortController): void => {
			if (pendingAsks.get(msgId) === ac) pendingAsks.delete(msgId);
		};
		const errorReason = (error: unknown): string => error instanceof Error ? error.message : String(error);

		const dispatch = (frame: Frame): void => {
			if (ended) return;
			switch (frame.t) {
				case "register": {
					// Registration is one-shot per socket: a second claim would overwrite the
					// live entry, and this socket's close would then unregister a handle it no
					// longer owns (or leak the one it silently abandoned).
					if (handle) {
						write({ t: "error", reason: "already registered" });
						return;
					}
					const fail = (): void => {
						write({ t: "error", reason: AUTH_FAILED });
						socket.destroy();
					};
					// Exclusive per handle, and only with the token minted for this spawn. Both tokens are
					// 32 bytes (isFrame here, isToken in expect()), so timingSafeEqual never sees a
					// length mismatch.
					const entry = expected.get(frame.handle);
					if (frame.handle === deps.supervisorHandle || connections.has(frame.handle) || !entry?.token
						|| !timingSafeEqual(entry.token, Buffer.from(frame.token, "hex"))) {
						fail();
						return;
					}
					entry.token.fill(0);
					entry.token = undefined;
					handle = frame.handle;
					bus.register(handle);
					connections.set(handle, conn);
					write({ t: "registered", handle });
					drain(handle);
					flushPendingSteer(handle);
					return;
				}
				case "send": {
					if (!handle) {
						write({ t: "error", reason: "send before register", msgId: frame.msgId });
						return;
					}
					const from = handle;
					// The child-side tools enforce the same scope; the host is where it binds.
					const inScope = frame.to === deps.supervisorHandle || (!frame.expectsReply && frame.kind === "progress"
						&& peersOf(from).some((p) => p.handle === frame.to));
					if (!inScope) {
						// Worded exactly like an absent recipient: no signal about what exists outside scope.
						write(frame.expectsReply
							? { t: "error", reason: `unknown peer: ${frame.to}`, msgId: frame.msgId }
							: { t: "sent", msgId: frame.msgId, delivered: false });
						return;
					}
					if (frame.expectsReply) {
						const ac = new AbortController();
						pendingAsks.set(frame.msgId, ac);
						try {
							bus.ask(from, frame.to, frame.text, { kind: frame.kind, signal: ac.signal }).then(
								(text) => {
									forgetAsk(frame.msgId, ac);
									write({ t: "replied", askId: frame.msgId, text });
								},
								(err: unknown) => {
									forgetAsk(frame.msgId, ac);
									write({ t: "error", reason: errorReason(err), msgId: frame.msgId });
								},
							);
						} catch (error) {
							forgetAsk(frame.msgId, ac);
							write({ t: "error", reason: errorReason(error), msgId: frame.msgId });
						}
					} else {
						// Admission is not an answer. Unknown/full inboxes both return false;
						// never label a full inbox "unknown peer" or a socket write "delivered".
						let delivered = false;
						try { delivered = bus.send(from, frame.to, frame.text, frame.kind); } catch { /* no confirmation */ }
						write({ t: "sent", msgId: frame.msgId, delivered });
					}
					return;
				}
				case "cancel": {
					if (!handle) {
						write({ t: "error", reason: "cancel before register", msgId: frame.msgId });
						return;
					}
					// The map is per socket/registered participant. A child can only cancel an
					// ask that this same connection originated; an id from another peer is ignored.
					pendingAsks.get(frame.msgId)?.abort();
					return;
				}
				case "list": {
					write({ t: "peers", reqId: frame.reqId, peers: handle ? peersOf(handle) : [] });
					return;
				}
				case "bye": {
					cleanup();
					socket.end();
					return;
				}
				default:
					return; // host→client-only frame types received from a client are ignored
			}
		};

		const handleFrame = (raw: unknown): void => {
			if (!isFrame(raw)) {
				// A registered client's malformed send/cancel is answered with its msgId so the request
				// settles at once instead of waiting out its timeout.
				const msgId = handle && typeof raw === "object" && raw !== null && "msgId" in raw && typeof raw.msgId === "string"
					&& "t" in raw && (raw.t === "send" || raw.t === "cancel") ? raw.msgId : undefined;
				write({ t: "error", reason: "invalid frame", ...(msgId !== undefined ? { msgId } : {}) });
				if (!handle) socket.destroy();
				return;
			}
			try {
				dispatch(raw);
			} catch (e) {
				write({
					t: "error",
					reason: e instanceof Error ? e.message : String(e),
					...(raw.t === "send" && raw.expectsReply ? { msgId: raw.msgId } : {}),
				});
			}
		};

		socket.on("data", createFrameReader(handleFrame, () => {
			// JSON parser diagnostics can contain the private registration token.
			write({ t: "error", reason: "invalid frame" });
			socket.destroy();
		}, MAX_CLIENT_FRAME_BYTES));
		socket.on("error", () => socket.destroy());
		socket.once("close", () => {
			sockets.delete(socket);
			cleanup();
		});
	}

	const server = await bindServer(netImpl, deps.endpoint, handleConnection);
	if (process.platform !== "win32") {
		try {
			chmodSync(deps.endpoint, 0o600);
		} catch (e) {
			// A fake transport has no socket file; a real one that cannot be tightened must not serve.
			if (existsSync(deps.endpoint)) {
				server.close();
				throw e;
			}
		}
	}

	const unsubBus = bus.onMessage((env) => {
		if (connections.has(env.to)) drain(env.to);
	});

	return {
		endpoint: deps.endpoint,
		connectedHandles: () => [...connections.keys()],
		steer(handle: string, text: string): boolean {
			const conn = connections.get(handle);
			if (conn) {
				conn.write({ t: "steer", text });
				return true;
			}
			if (!expected.has(handle) || !text.trim()) return false;
			const queued = pendingSteer.get(handle) ?? [];
			if (queued.length >= MAX_PENDING_STEERS) return false;
			queued.push(text);
			pendingSteer.set(handle, queued);
			return true;
		},
		expect(handle: string, info: ExpectedChild): void {
			if (!isToken(info.token)) throw new Error("broker host: expect() needs a 64-hex-character token");
			expected.get(handle)?.token?.fill(0);
			expected.set(handle, { token: Buffer.from(info.token, "hex"), label: info.label ?? handle,
				group: info.group ?? "", peers: info.peers === true });
		},
		forget(handle: string): void {
			dropExpected(handle);
			pendingSteer.delete(handle);
		},
		async close(): Promise<void> {
			if (closed) return;
			closed = true;
			unsubBus();
			for (const h of [...expected.keys()]) dropExpected(h);
			pendingSteer.clear();
			for (const h of [...connections.keys()]) unregisterConnection(h);
			for (const s of [...sockets]) {
				try {
					s.destroy();
				} catch {
					/* ignore */
				}
			}
			sockets.clear();
			await new Promise<void>((resolve) => {
				try {
					server.close(() => resolve());
				} catch {
					resolve();
				}
			});
		},
	};
}
