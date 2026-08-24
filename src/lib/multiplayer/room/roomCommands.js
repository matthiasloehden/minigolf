import { normalizeCourseDescriptor } from "../courseDescriptor.js";
import {
  canStartRoom,
  createRoomPlayer,
  PLAYER_CONNECTION,
  ROOM_PHASE,
} from "./roomState.js";

export const ROOM_COMMAND = Object.freeze({
  SET_READY: "room.set-ready",
  SET_COURSE: "room.set-course",
  START: "room.start",
});

export class RoomCommandError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RoomCommandError";
    this.code = code;
  }
}

export function reduceRoomCommand(state, { actorPlayerId, command }, options = {}) {
  if (!command || typeof command !== "object") {
    throw new RoomCommandError("INVALID_COMMAND", "Room command must be an object");
  }
  const actor = state.players.find((player) => player.playerId === actorPlayerId);
  if (!actor) throw new RoomCommandError("UNKNOWN_PLAYER", "Player is not part of this room");

  switch (command.type) {
    case ROOM_COMMAND.SET_READY:
      return setReady(state, actorPlayerId, command.ready);
    case ROOM_COMMAND.SET_COURSE:
      assertHost(state, actorPlayerId);
      return setCourse(state, command.course);
    case ROOM_COMMAND.START:
      assertHost(state, actorPlayerId);
      if (!canStartRoom(state, options)) {
        throw new RoomCommandError("ROOM_NOT_READY", "The room is not ready to start");
      }
      return revise(state, { phase: ROOM_PHASE.STARTING });
    default:
      throw new RoomCommandError("UNKNOWN_COMMAND", `Unknown room command: ${command.type}`);
  }
}

export function addPlayerToRoom(state, identity) {
  if (state.phase !== ROOM_PHASE.LOBBY) {
    throw new RoomCommandError("MATCH_STARTED", "This match has already started");
  }
  if (state.players.length >= state.maxPlayers) {
    throw new RoomCommandError("ROOM_FULL", "This room is full");
  }
  if (state.players.some((player) => player.playerId === identity.playerId)) {
    throw new RoomCommandError("DUPLICATE_PLAYER", "This player is already in the room");
  }
  const nextJoinOrder = state.players.reduce((max, player) => Math.max(max, player.joinOrder), -1) + 1;
  return revise(state, { players: [...state.players, createRoomPlayer(identity, nextJoinOrder)] });
}

export function removePlayerFromRoom(state, playerId) {
  if (playerId === state.hostPlayerId) {
    throw new RoomCommandError("HOST_LEFT", "The room host left");
  }
  if (!state.players.some((player) => player.playerId === playerId)) return state;
  return revise(state, { players: state.players.filter((player) => player.playerId !== playerId) });
}

function setReady(state, actorPlayerId, ready) {
  if (state.phase !== ROOM_PHASE.LOBBY) throw new RoomCommandError("MATCH_STARTED", "Ready state cannot change after start");
  if (typeof ready !== "boolean") throw new RoomCommandError("INVALID_READY", "ready must be a boolean");
  if (!state.course && ready) throw new RoomCommandError("COURSE_REQUIRED", "Select and load a course before readying up");
  return revise(state, {
    players: state.players.map((player) =>
      player.playerId === actorPlayerId ? { ...player, ready } : player,
    ),
  });
}

function setCourse(state, course) {
  if (state.phase !== ROOM_PHASE.LOBBY) throw new RoomCommandError("MATCH_STARTED", "Course cannot change after start");
  const normalized = normalizeCourseDescriptor(course);
  return revise(state, {
    course: normalized,
    players: state.players.map((player) => ({ ...player, ready: false })),
  });
}

function assertHost(state, actorPlayerId) {
  if (actorPlayerId !== state.hostPlayerId) {
    throw new RoomCommandError("HOST_ONLY", "Only the room host can do that");
  }
}

function revise(state, patch) {
  return { ...state, ...patch, revision: state.revision + 1 };
}
