import { MultiplayerSession } from "../MultiplayerSession.js";
import { CONNECTION_STATE } from "../transport/MultiplayerTransport.js";
import { normalizePlayerIdentity } from "../identity.js";
import {
  addPlayerToRoom,
  reduceRoomCommand,
  removePlayerFromRoom,
  ROOM_COMMAND,
  RoomCommandError,
} from "./roomCommands.js";
import {
  createRoomState,
  normalizeRoomState,
  PLAYER_CONNECTION,
} from "./roomState.js";

export const ROOM_MESSAGE = Object.freeze({
  HELLO: "room.hello",
  COMMAND: "room.command",
  STATE: "room.state",
  REJECT: "room.reject",
});

const COMMAND_DEDUPLICATION_WINDOW = 512;
const DEFAULT_JOIN_TIMEOUT_MS = 12_000;

/**
 * Host-authoritative room domain on top of MultiplayerSession.
 *
 * The authority is intentionally isolated here: a future server adapter can
 * accept the same commands and publish the same canonical room state without
 * changing lobby/game UI or transport-independent domain rules.
 */
export class RoomController {
  constructor({
    transport,
    player,
    isHost = false,
    maxPlayers,
    minPlayers,
    createId = () => crypto.randomUUID(),
    joinTimeoutMs = DEFAULT_JOIN_TIMEOUT_MS,
  }) {
    if (!transport) throw new Error("A multiplayer transport is required");
    this.player = normalizePlayerIdentity(player);
    this.isHost = Boolean(isHost);
    this.maxPlayers = maxPlayers;
    this.minPlayers = minPlayers;
    this.createId = createId;
    this.joinTimeoutMs = joinTimeoutMs;
    this.roomId = null;
    this.roomState = null;
    this.playerByPeer = new Map();
    this.peerByPlayer = new Map();
    this.seenCommands = new RecentIds(COMMAND_DEDUPLICATION_WINDOW);
    this.listeners = {
      state: new Set(),
      error: new Set(),
      connection: new Set(),
    };

    this.session = new MultiplayerSession({
      transport,
      getSnapshot: () => ({ room: this.roomState }),
      applySnapshot: (snapshot, { from }) => this._adoptSnapshot(snapshot, from),
      createId,
    });

    this.unsubscribe = [
      this.session.onMessage((event) => this._handleMessage(event)),
      this.session.onPeerJoined((peerId) => this._handlePeerJoined(peerId)),
      this.session.onPeerLeft((peerId) => this._handlePeerLeft(peerId)),
      this.session.onStateChanged((state) => this._emit("connection", state)),
    ];
  }

  get state() {
    return this.roomState;
  }

  get connectionState() {
    return this.session.state;
  }

  get localPlayer() {
    return this.roomState?.players.find((player) => player.playerId === this.player.playerId) ?? null;
  }

  async connect({ roomId, peerId } = {}) {
    if (!roomId) throw new Error("roomId is required");
    if (this.roomId) throw new Error("RoomController is already connected");
    this.roomId = roomId;

    if (this.isHost) {
      this.roomState = createRoomState({
        roomId,
        hostPlayer: this.player,
        maxPlayers: this.maxPlayers,
      });
    }

    try {
      await this.session.connect({ roomId, peerId });
      this._registerPeer(this.session.peerId, this.player.playerId);

      if (this.isHost) {
        this._emitState();
        this._broadcastState();
      } else {
        const joined = this._waitUntilJoined();
        this._sendHello();
        await joined;
      }
      return this.roomState;
    } catch (error) {
      this.roomId = null;
      try {
        await this.session.disconnect();
      } catch {
        // Preserve the original connection/join error.
      }
      throw error;
    }
  }

  async disconnect() {
    await this.session.disconnect();
    this.roomId = null;
    this.roomState = null;
    this.playerByPeer.clear();
    this.peerByPlayer.clear();
  }

  async dispose() {
    try {
      await this.session.dispose();
    } finally {
      for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
      for (const listeners of Object.values(this.listeners)) listeners.clear();
      this.roomId = null;
      this.roomState = null;
      this.playerByPeer.clear();
      this.peerByPlayer.clear();
    }
  }

  setReady(ready) {
    return this.sendCommand({ type: ROOM_COMMAND.SET_READY, ready });
  }

  setCourse(course) {
    return this.sendCommand({ type: ROOM_COMMAND.SET_COURSE, course });
  }

  start() {
    return this.sendCommand({ type: ROOM_COMMAND.START });
  }

  sendCommand(command) {
    if (!this.roomState || !this.session.peerId) {
      throw new Error("Join a room before sending commands");
    }
    const commandId = this.createId();
    const envelope = {
      commandId,
      actorPlayerId: this.player.playerId,
      command,
    };

    if (this.isHost) {
      this._applyCommand(envelope);
    } else {
      const hostPeerId = this.peerByPlayer.get(this.roomState.hostPlayerId);
      if (!hostPeerId) throw new Error("Room host connection is unavailable");
      this.session.sendReliable(ROOM_MESSAGE.COMMAND, envelope, { to: hostPeerId });
    }
    return commandId;
  }

  onStateChanged(handler) {
    return this._subscribe("state", handler);
  }

  onError(handler) {
    return this._subscribe("error", handler);
  }

  onConnectionChanged(handler) {
    return this._subscribe("connection", handler);
  }

  _handleMessage({ message, from }) {
    try {
      switch (message.type) {
        case ROOM_MESSAGE.HELLO:
          this._handleHello(message.payload, from);
          break;
        case ROOM_MESSAGE.COMMAND:
          if (this.isHost) this._handleRemoteCommand(message.payload, from);
          break;
        case ROOM_MESSAGE.STATE:
          this._handleStateMessage(message.payload, from);
          break;
        case ROOM_MESSAGE.REJECT:
          this._handleReject(message.payload, from);
          break;
      }
    } catch (error) {
      this._emitError(error);
    }
  }

  _handlePeerJoined(peerId) {
    // Trystero can resolve connect() before remote peers are discovered. Re-send
    // our identity when a data-channel peer appears so the room handshake cannot
    // be lost just because the initial broadcast had no recipients yet.
    if (!this.session.peerId) return;
    this._sendHello({ to: peerId });

    if (this.isHost && this.roomState) {
      this._sendState({ to: peerId });
    }
  }

  _handlePeerLeft(peerId) {
    const playerId = this.playerByPeer.get(peerId);
    if (!playerId) return;
    this._unregisterPeer(peerId, playerId);

    if (!this.roomState || playerId === this.player.playerId) return;
    if (!this.isHost) {
      if (playerId === this.roomState.hostPlayerId) {
        this._emitError(new RoomCommandError("HOST_LEFT", "The room host disconnected"));
      }
      return;
    }

    try {
      this.roomState = removePlayerFromRoom(this.roomState, playerId);
      this._emitState();
      this._broadcastState();
    } catch (error) {
      this._emitError(error);
    }
  }

  _handleHello(payload, from) {
    const identity = normalizePlayerIdentity(payload?.player);
    if (identity.playerId === this.player.playerId && from !== this.session.peerId) {
      throw new RoomCommandError("DUPLICATE_PLAYER", "This player identity is already connected");
    }

    const existingPeer = this.peerByPlayer.get(identity.playerId);
    if (existingPeer && existingPeer !== from) {
      if (this.isHost) this._sendReject(from, "DUPLICATE_PLAYER", "This player is already connected");
      return;
    }
    this._registerPeer(from, identity.playerId);

    if (!this.isHost || identity.playerId === this.player.playerId) return;
    const alreadyJoined = this.roomState.players.some((player) => player.playerId === identity.playerId);
    if (alreadyJoined) {
      this._sendState({ to: from });
      return;
    }

    try {
      this.roomState = addPlayerToRoom(this.roomState, identity);
      this._emitState();
      this._broadcastState();
    } catch (error) {
      if (error instanceof RoomCommandError) {
        this._sendReject(from, error.code, error.message);
        return;
      }
      throw error;
    }
  }

  _handleRemoteCommand(payload, from) {
    if (!payload || typeof payload !== "object") return;
    if (this.playerByPeer.get(from) !== payload.actorPlayerId) {
      this._sendReject(from, "IDENTITY_MISMATCH", "Command identity does not match its connection");
      return;
    }
    try {
      this._applyCommand(payload);
    } catch (error) {
      if (error instanceof RoomCommandError) {
        this._sendReject(from, error.code, error.message);
        return;
      }
      throw error;
    }
  }

  _applyCommand(envelope) {
    if (!isNonEmptyString(envelope?.commandId) || this.seenCommands.has(envelope.commandId)) return;
    this.seenCommands.add(envelope.commandId);
    this.roomState = reduceRoomCommand(this.roomState, envelope, {
      minPlayers: this.minPlayers,
    });
    this._emitState();
    this._broadcastState();
  }

  _handleStateMessage(payload, from) {
    // The local host is the authority for this room and never adopts state from
    // a remote peer. Host migration deliberately belongs to the recovery layer.
    if (this.isHost) return;

    const candidate = normalizeRoomState(payload?.state);
    if (candidate.roomId !== this.roomId) return;
    if (
      this.roomState &&
      candidate.hostPlayerId !== this.roomState.hostPlayerId
    ) {
      return;
    }

    const knownHostPeer = this.peerByPlayer.get(candidate.hostPlayerId);
    if (knownHostPeer && knownHostPeer !== from) return;
    if (!knownHostPeer) this._registerPeer(from, candidate.hostPlayerId);
    this._adoptState(candidate);
  }

  _adoptSnapshot(snapshot, from) {
    const hostPlayerId = this.roomState?.hostPlayerId;
    const hostPeerId = hostPlayerId ? this.peerByPlayer.get(hostPlayerId) : null;
    if (!this.isHost && hostPeerId && hostPeerId !== from) return false;
    if (this.isHost && from !== this.session.peerId) return false;
    return this._adoptState(snapshot?.room);
  }

  _adoptState(value) {
    if (!value) return false;
    const candidate = normalizeRoomState(value);
    if (candidate.roomId !== this.roomId) return false;
    if (this.roomState && candidate.revision <= this.roomState.revision) return false;
    this.roomState = candidate;
    this._emitState();
    return true;
  }

  _handleReject(payload, from) {
    const hostPlayerId = this.roomState?.hostPlayerId;
    const hostPeerId = hostPlayerId ? this.peerByPlayer.get(hostPlayerId) : null;
    if (hostPeerId && hostPeerId !== from) return;
    const code = isNonEmptyString(payload?.code) ? payload.code : "ROOM_REJECTED";
    const message = isNonEmptyString(payload?.message) ? payload.message : "The room rejected this request";
    this._emitError(new RoomCommandError(code, message));
  }

  _sendHello(options = {}) {
    this.session.sendReliable(ROOM_MESSAGE.HELLO, { player: this.player }, options);
  }

  _sendState(options = {}) {
    if (!this.roomState) return;
    this.session.sendReliable(ROOM_MESSAGE.STATE, { state: this.roomState }, options);
  }

  _broadcastState() {
    if (this.session.state === CONNECTION_STATE.CONNECTED) this._sendState();
  }

  _sendReject(to, code, message) {
    this.session.sendReliable(ROOM_MESSAGE.REJECT, { code, message }, { to });
  }

  _registerPeer(peerId, playerId) {
    if (!isNonEmptyString(peerId) || !isNonEmptyString(playerId)) return;
    const previousPlayer = this.playerByPeer.get(peerId);
    if (previousPlayer && previousPlayer !== playerId) this.peerByPlayer.delete(previousPlayer);
    const previousPeer = this.peerByPlayer.get(playerId);
    if (previousPeer && previousPeer !== peerId) this.playerByPeer.delete(previousPeer);
    this.playerByPeer.set(peerId, playerId);
    this.peerByPlayer.set(playerId, peerId);
  }

  _unregisterPeer(peerId, playerId) {
    this.playerByPeer.delete(peerId);
    if (this.peerByPlayer.get(playerId) === peerId) this.peerByPlayer.delete(playerId);
  }

  _waitUntilJoined() {
    if (this.localPlayer) return Promise.resolve(this.roomState);
    return new Promise((resolve, reject) => {
      let timeout;
      const offState = this.onStateChanged((state) => {
        if (state.players.some((player) => player.playerId === this.player.playerId)) {
          cleanup();
          resolve(state);
        }
      });
      const offError = this.onError((error) => {
        if (["ROOM_FULL", "MATCH_STARTED", "DUPLICATE_PLAYER"].includes(error.code)) {
          cleanup();
          reject(error);
        }
      });
      const cleanup = () => {
        offState();
        offError();
        clearTimeout(timeout);
      };
      timeout = setTimeout(() => {
        cleanup();
        reject(new RoomCommandError("ROOM_NOT_FOUND", "No room host responded"));
      }, this.joinTimeoutMs);
    });
  }

  _emitState() {
    this._emit("state", this.roomState);
  }

  _emitError(error) {
    this._emit("error", error instanceof Error ? error : new Error(String(error)));
  }

  _subscribe(eventName, handler) {
    if (typeof handler !== "function") throw new TypeError("Listener must be a function");
    const listeners = this.listeners[eventName];
    listeners.add(handler);
    return () => listeners.delete(handler);
  }

  _emit(eventName, value) {
    for (const listener of [...this.listeners[eventName]]) listener(value);
  }
}

class RecentIds {
  constructor(limit) {
    this.limit = limit;
    this.ids = new Set();
    this.queue = [];
  }
  has(id) { return this.ids.has(id); }
  add(id) {
    if (this.ids.has(id)) return;
    this.ids.add(id);
    this.queue.push(id);
    if (this.queue.length > this.limit) this.ids.delete(this.queue.shift());
  }
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}
