import {
  CONNECTION_STATE,
  DELIVERY,
  MultiplayerTransport,
} from "./MultiplayerTransport.js";

const RELIABLE_ACTION = "mg-rel-v1";
const REALTIME_ACTION = "mg-rt-v1";

/**
 * WebRTC transport backed by Trystero's default Nostr signaling strategy.
 *
 * Trystero owns peer discovery and WebRTC lifecycle. This adapter only maps
 * its room/action API onto the transport contract used by MultiplayerSession.
 */
export class TrysteroTransport extends MultiplayerTransport {
  constructor({
    appId,
    roomConfig = {},
    loadTrystero = () => import("trystero"),
    connectivityTarget = globalThis,
  }) {
    super();

    if (typeof appId !== "string" || appId.length === 0) {
      throw new Error("A Trystero appId is required");
    }

    this.appId = appId;
    this.roomConfig = roomConfig;
    this.loadTrystero = loadTrystero;
    this.connectivityTarget = connectivityTarget;
    this.state = CONNECTION_STATE.IDLE;
    this.room = null;
    this.reliableAction = null;
    this.realtimeAction = null;
    this.peerId = null;
    this.listeners = {
      message: new Set(),
      peerJoined: new Set(),
      peerLeft: new Set(),
      stateChanged: new Set(),
    };

    this.handleOffline = () => {
      if (this.state === CONNECTION_STATE.CONNECTED) {
        this._setState(CONNECTION_STATE.RECONNECTING);
      }
    };

    this.handleOnline = () => {
      if (this.state === CONNECTION_STATE.RECONNECTING) {
        this._setState(CONNECTION_STATE.CONNECTED);
      }
    };
  }

  async connect({ roomId }) {
    if (
      this.state === CONNECTION_STATE.CONNECTED ||
      this.state === CONNECTION_STATE.CONNECTING ||
      this.state === CONNECTION_STATE.RECONNECTING
    ) {
      throw new Error("Transport is already connected");
    }
    if (!roomId) {
      throw new Error("roomId is required");
    }

    this._setState(CONNECTION_STATE.CONNECTING);

    try {
      const { joinRoom, selfId } = await this.loadTrystero();
      if (typeof joinRoom !== "function" || typeof selfId !== "string") {
        throw new Error("Invalid Trystero module");
      }

      const room = joinRoom(
        { ...this.roomConfig, appId: this.appId },
        roomId,
      );

      this.room = room;
      this.peerId = selfId;
      this.reliableAction = room.makeAction(RELIABLE_ACTION);
      this.realtimeAction = room.makeAction(REALTIME_ACTION);
      this._bindRoomEvents();
      this._bindConnectivityEvents();
      this._setState(CONNECTION_STATE.CONNECTED);

      return { peerId: selfId };
    } catch (error) {
      try {
        await this._cleanupRoom();
      } catch {
        // Preserve the connection error; cleanup is best-effort on failed setup.
      }
      this.peerId = null;
      this._setState(CONNECTION_STATE.DISCONNECTED);
      throw error;
    }
  }

  async disconnect() {
    if (this.state === CONNECTION_STATE.DISCONNECTED) {
      return;
    }

    this._unbindConnectivityEvents();
    try {
      await this._cleanupRoom();
    } finally {
      this.peerId = null;
      this._setState(CONNECTION_STATE.DISCONNECTED);
    }
  }

  sendReliable(message, options = {}) {
    return this._send(this.reliableAction, message, options);
  }

  sendRealtime(message, options = {}) {
    return this._send(this.realtimeAction, message, options);
  }

  onMessage(handler) {
    return this._subscribe("message", handler);
  }

  onPeerJoined(handler) {
    return this._subscribe("peerJoined", handler);
  }

  onPeerLeft(handler) {
    return this._subscribe("peerLeft", handler);
  }

  onStateChanged(handler) {
    return this._subscribe("stateChanged", handler);
  }

  _bindRoomEvents() {
    this.reliableAction.onMessage = (data, { peerId }) => {
      this._emit("message", { data, delivery: DELIVERY.RELIABLE, from: peerId });
    };
    this.realtimeAction.onMessage = (data, { peerId }) => {
      this._emit("message", { data, delivery: DELIVERY.REALTIME, from: peerId });
    };
    this.room.onPeerJoin = (peerId) => this._emit("peerJoined", peerId);
    this.room.onPeerLeave = (peerId) => this._emit("peerLeft", peerId);
  }

  _bindConnectivityEvents() {
    this.connectivityTarget?.addEventListener?.("offline", this.handleOffline);
    this.connectivityTarget?.addEventListener?.("online", this.handleOnline);
  }

  _unbindConnectivityEvents() {
    this.connectivityTarget?.removeEventListener?.("offline", this.handleOffline);
    this.connectivityTarget?.removeEventListener?.("online", this.handleOnline);
  }

  _send(action, message, { to } = {}) {
    if (this.state !== CONNECTION_STATE.CONNECTED || !action) {
      throw new Error("Cannot send while transport is not connected");
    }

    return action.send(message, to ? { target: to } : undefined);
  }

  async _cleanupRoom() {
    if (!this.room) {
      return;
    }

    this.room.onPeerJoin = null;
    this.room.onPeerLeave = null;
    if (this.reliableAction) {
      this.reliableAction.onMessage = null;
    }
    if (this.realtimeAction) {
      this.realtimeAction.onMessage = null;
    }

    const room = this.room;
    this.room = null;
    this.reliableAction = null;
    this.realtimeAction = null;
    await room.leave();
  }

  _subscribe(eventName, handler) {
    if (typeof handler !== "function") {
      throw new TypeError("Listener must be a function");
    }

    const listeners = this.listeners[eventName];
    listeners.add(handler);
    return () => listeners.delete(handler);
  }

  _emit(eventName, value) {
    for (const listener of [...this.listeners[eventName]]) {
      listener(value);
    }
  }

  _setState(state) {
    if (state === this.state) {
      return;
    }

    this.state = state;
    this._emit("stateChanged", state);
  }
}
