import { MultiplayerSession } from "./MultiplayerSession.js";
import { CONNECTION_STATE } from "./transport/MultiplayerTransport.js";

export const GAME_MESSAGE = Object.freeze({
  PLAYER_STATE: "game.player-state",
  BALL_POSITION: "game.ball-position",
  STATE_REQUEST: "game.state-request",
});

const SNAPSHOT_VERSION = 1;
const DEFAULT_REALTIME_INTERVAL_MS = 100;

/**
 * Synchronizes Mini Golf player state without coupling gameplay to a transport.
 * Local physics remains authoritative for the local ball; remote positions are
 * transient visual updates and durable progress is sent reliably.
 */
export class GameMultiplayer {
  constructor({
    transport = null,
    session = null,
    getLocalState,
    onRemoteState = () => {},
    onRemoteLeft = () => {},
    now = () => Date.now(),
    realtimeIntervalMs = DEFAULT_REALTIME_INTERVAL_MS,
  }) {
    if (typeof getLocalState !== "function") {
      throw new TypeError("getLocalState must be a function");
    }
    if (!Number.isFinite(realtimeIntervalMs) || realtimeIntervalMs < 0) {
      throw new RangeError("realtimeIntervalMs must be a non-negative number");
    }
    if (Boolean(transport) === Boolean(session)) {
      throw new Error("Provide exactly one of transport or session");
    }

    this.getLocalState = getLocalState;
    this.onRemoteState = onRemoteState;
    this.onRemoteLeft = onRemoteLeft;
    this.now = now;
    this.realtimeIntervalMs = realtimeIntervalMs;
    this.lastRealtimeSentAt = -Infinity;
    this.localBallSequence = 0;
    this.remoteBallSequences = new Map();
    this.remoteStates = new Map();
    this.stateListeners = new Set();
    this.ownsSession = !session;

    this.session = session ?? new MultiplayerSession({
      transport,
      getSnapshot: () => this._createSnapshot(),
      applySnapshot: (snapshot) => this._applySnapshot(snapshot),
    });

    this.unsubscribe = [
      this.session.onMessage((event) => this._handleMessage(event)),
      this.session.onPeerJoined((peerId) => this._handlePeerJoined(peerId)),
      this.session.onPeerLeft((peerId) => this._handlePeerLeft(peerId)),
      this.session.onStateChanged((state) => this._emitState(state)),
    ];
  }

  get peerId() {
    return this.session.peerId;
  }

  get state() {
    return this.session.state;
  }

  async connect({ roomId, peerId } = {}) {
    if (this.ownsSession) {
      await this.session.connect({ roomId, peerId });
    } else if (!this.session.peerId) {
      throw new Error("Shared multiplayer session must already be connected");
    }

    this.publishState();
    this.session.sendReliable(GAME_MESSAGE.STATE_REQUEST, {});
    return this.peerId;
  }

  async disconnect() {
    if (this.ownsSession) {
      await this.session.disconnect();
    }
    this._clearRemoteStates();
  }

  async dispose() {
    try {
      if (this.ownsSession) {
        await this.session.dispose();
      }
    } finally {
      for (const unsubscribe of this.unsubscribe.splice(0)) {
        unsubscribe();
      }
      this.stateListeners.clear();
      this._clearRemoteStates();
    }
  }

  onStateChanged(handler) {
    if (typeof handler !== "function") {
      throw new TypeError("Listener must be a function");
    }
    this.stateListeners.add(handler);
    return () => this.stateListeners.delete(handler);
  }

  publishState(options = {}) {
    if (!this.peerId) {
      return false;
    }

    this.session.sendReliable(
      GAME_MESSAGE.PLAYER_STATE,
      normalizePlayerState(this.getLocalState()),
      options,
    );
    return true;
  }

  publishBallPosition(position, hole, { force = false } = {}) {
    if (!this.peerId) {
      return false;
    }

    const now = this.now();
    if (!force && now - this.lastRealtimeSentAt < this.realtimeIntervalMs) {
      return false;
    }

    this.lastRealtimeSentAt = now;
    this.localBallSequence += 1;
    this.session.sendRealtime(GAME_MESSAGE.BALL_POSITION, {
      position: normalizePosition(position),
      hole: normalizeHole(hole),
      sequence: this.localBallSequence,
      sampledAt: now,
    });
    return true;
  }

  _handlePeerJoined(peerId) {
    if (this.state === CONNECTION_STATE.CONNECTED && this.peerId) {
      this.publishState({ to: peerId });
    }
  }

  _handlePeerLeft(peerId) {
    this.remoteBallSequences.delete(peerId);
    if (!this.remoteStates.delete(peerId)) {
      return;
    }
    this.onRemoteLeft(peerId);
  }

  _handleMessage({ message, from }) {
    try {
      if (message.type === GAME_MESSAGE.STATE_REQUEST) {
        this.publishState({ to: from });
        return;
      }

      if (message.type === GAME_MESSAGE.PLAYER_STATE) {
        const current = this.remoteStates.get(message.senderId);
        this._setRemoteState(message.senderId, {
          ...normalizePlayerState(message.payload),
          sequence: current?.sequence ?? 0,
          sampledAt: current?.sampledAt ?? null,
        });
        return;
      }

      if (message.type === GAME_MESSAGE.BALL_POSITION) {
        const sequence = normalizeSequence(message.payload?.sequence);
        const lastSequence =
          this.remoteBallSequences.get(message.senderId) ?? 0;
        if (sequence <= lastSequence) return;

        this.remoteBallSequences.set(message.senderId, sequence);
        const current = this.remoteStates.get(message.senderId) ?? emptyPlayerState();
        this._setRemoteState(message.senderId, {
          ...current,
          position: normalizePosition(message.payload?.position),
          hole: normalizeHole(message.payload?.hole),
          sequence,
          sampledAt: normalizeSampledAt(message.payload?.sampledAt),
        });
      }
    } catch {
      // Invalid game payloads are ignored at the game boundary. The session has
      // already validated the shared protocol envelope.
    }
  }

  _createSnapshot() {
    const players = [];

    if (this.peerId) {
      players.push({
        peerId: this.peerId,
        state: normalizePlayerState(this.getLocalState()),
      });
    }

    for (const [peerId, state] of this.remoteStates) {
      players.push({ peerId, state });
    }

    return { version: SNAPSHOT_VERSION, players };
  }

  _applySnapshot(snapshot) {
    if (
      !snapshot ||
      snapshot.version !== SNAPSHOT_VERSION ||
      !Array.isArray(snapshot.players)
    ) {
      return;
    }

    for (const player of snapshot.players) {
      if (
        !player ||
        typeof player.peerId !== "string" ||
        player.peerId === this.peerId
      ) {
        continue;
      }

      try {
        this._setRemoteState(
          player.peerId,
          normalizePlayerState(player.state),
        );
      } catch {
        // One malformed peer entry must not invalidate the remaining snapshot.
      }
    }
  }

  _setRemoteState(peerId, state) {
    this.remoteStates.set(peerId, state);
    this.onRemoteState(peerId, state);
  }

  _clearRemoteStates() {
    const peerIds = [...this.remoteStates.keys()];
    this.remoteStates.clear();
    this.remoteBallSequences.clear();
    for (const peerId of peerIds) {
      this.onRemoteLeft(peerId);
    }
  }

  _emitState(state) {
    for (const listener of [...this.stateListeners]) {
      listener(state);
    }
  }
}

function emptyPlayerState() {
  return {
    hole: 0,
    position: null,
    shots: [],
    completed: false,
    color: "#FF0000",
    sequence: 0,
    sampledAt: null,
  };
}

function normalizePlayerState(value) {
  if (!value || typeof value !== "object") {
    throw new TypeError("Player state must be an object");
  }

  return {
    hole: normalizeHole(value.hole),
    position:
      value.position === null || value.position === undefined
        ? null
        : normalizePosition(value.position),
    shots: normalizeShots(value.shots),
    completed: Boolean(value.completed),
    color:
      typeof value.color === "string" && value.color.length <= 64
        ? value.color
        : "#FF0000",
  };
}

function normalizeHole(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError("Hole must be a non-negative integer");
  }
  return value;
}

function normalizeShots(value) {
  if (
    !Array.isArray(value) ||
    !value.every((shot) => Number.isSafeInteger(shot) && shot >= 0)
  ) {
    throw new TypeError("Shots must be an array of non-negative integers");
  }
  return [...value];
}

function normalizePosition(value) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every(Number.isFinite)
  ) {
    throw new TypeError("Position must contain three finite numbers");
  }
  return [...value];
}

function normalizeSequence(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError("Ball sequence must be a positive integer");
  }
  return value;
}

function normalizeSampledAt(value) {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError("Ball sample time must be a non-negative finite number");
  }
  return value;
}
