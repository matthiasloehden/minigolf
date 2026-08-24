import { normalizeCourseDescriptor } from "../courseDescriptor.js";
import { normalizePlayerIdentity } from "../identity.js";

export const ROOM_STATE_VERSION = 1;
export const ROOM_PHASE = Object.freeze({
  LOBBY: "lobby",
  STARTING: "starting",
});
export const PLAYER_CONNECTION = Object.freeze({
  CONNECTED: "connected",
  DISCONNECTED: "disconnected",
});
export const DEFAULT_MAX_PLAYERS = 8;
export const DEFAULT_MIN_PLAYERS = 1;

export function createRoomState({ roomId, hostPlayer, maxPlayers = DEFAULT_MAX_PLAYERS }) {
  if (!isNonEmptyString(roomId)) throw new TypeError("roomId is required");
  validatePlayerLimit(maxPlayers);
  const host = createRoomPlayer(hostPlayer, 0);

  return {
    version: ROOM_STATE_VERSION,
    roomId,
    revision: 0,
    phase: ROOM_PHASE.LOBBY,
    hostPlayerId: host.playerId,
    maxPlayers,
    course: null,
    players: [host],
  };
}

export function normalizeRoomState(value) {
  if (!value || typeof value !== "object") throw new TypeError("Room state must be an object");
  if (value.version !== ROOM_STATE_VERSION) throw new TypeError("Unsupported room state version");
  if (!isNonEmptyString(value.roomId)) throw new TypeError("Room state requires roomId");
  if (!Number.isSafeInteger(value.revision) || value.revision < 0) throw new TypeError("Room revision is invalid");
  if (!Object.values(ROOM_PHASE).includes(value.phase)) throw new TypeError("Room phase is invalid");
  validatePlayerLimit(value.maxPlayers);
  if (!Array.isArray(value.players) || value.players.length < 1 || value.players.length > value.maxPlayers) {
    throw new TypeError("Room players are invalid");
  }

  const playerIds = new Set();
  const players = value.players.map((player, index) => {
    const normalized = normalizeRoomPlayer(player, index);
    if (playerIds.has(normalized.playerId)) throw new TypeError("Room contains duplicate player IDs");
    playerIds.add(normalized.playerId);
    return normalized;
  });
  if (!playerIds.has(value.hostPlayerId)) throw new TypeError("Room host must be a room player");

  return {
    version: ROOM_STATE_VERSION,
    roomId: value.roomId,
    revision: value.revision,
    phase: value.phase,
    hostPlayerId: value.hostPlayerId,
    maxPlayers: value.maxPlayers,
    course: value.course ? normalizeCourseDescriptor(value.course) : null,
    players,
  };
}

export function canStartRoom(state, { minPlayers = DEFAULT_MIN_PLAYERS } = {}) {
  const connected = state.players.filter((player) => player.connection === PLAYER_CONNECTION.CONNECTED);
  return (
    state.phase === ROOM_PHASE.LOBBY &&
    state.course !== null &&
    connected.length >= minPlayers &&
    connected.every((player) => player.ready)
  );
}

export function createRoomPlayer(identity, joinOrder) {
  const normalized = normalizePlayerIdentity(identity);
  return {
    ...normalized,
    joinOrder,
    ready: false,
    connection: PLAYER_CONNECTION.CONNECTED,
  };
}

function normalizeRoomPlayer(value, fallbackJoinOrder) {
  const identity = normalizePlayerIdentity(value);
  const joinOrder = Number.isSafeInteger(value.joinOrder) && value.joinOrder >= 0
    ? value.joinOrder
    : fallbackJoinOrder;
  if (typeof value.ready !== "boolean") throw new TypeError("Player ready state is invalid");
  if (!Object.values(PLAYER_CONNECTION).includes(value.connection)) throw new TypeError("Player connection state is invalid");
  return { ...identity, joinOrder, ready: value.ready, connection: value.connection };
}

function validatePlayerLimit(value) {
  if (!Number.isSafeInteger(value) || value < 2 || value > 16) {
    throw new RangeError("maxPlayers must be between 2 and 16");
  }
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}
