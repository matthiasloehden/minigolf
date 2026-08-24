import test from "node:test";
import assert from "node:assert/strict";

import { createCourseDescriptor, courseMatchesDescriptor } from "../../src/lib/multiplayer/courseDescriptor.js";
import { createPlayerIdentity, getOrCreatePlayerId } from "../../src/lib/multiplayer/identity.js";
import { addPlayerToRoom, reduceRoomCommand, ROOM_COMMAND, RoomCommandError } from "../../src/lib/multiplayer/room/roomCommands.js";
import { canStartRoom, createRoomState, ROOM_PHASE } from "../../src/lib/multiplayer/room/roomState.js";

const alice = createPlayerIdentity({ playerId: "player-alice", nickname: "Alice", color: "#112233" });
const bob = createPlayerIdentity({ playerId: "player-bob", nickname: "Bob", color: "#445566" });
const course = {
  id: "practice",
  name: "Practice",
  theme: "clear",
  holes: [{ par: 2, controlPoints: [{ position: [0, 0, 0] }], blocks: [] }],
};

function command(state, actorPlayerId, value) {
  return reduceRoomCommand(state, { actorPlayerId, command: value });
}

test("player identity is stable within storage and independent from peer IDs", () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  let calls = 0;
  const createId = () => `player-${++calls}`;
  assert.equal(getOrCreatePlayerId({ storage, createId }), "player-1");
  assert.equal(getOrCreatePlayerId({ storage, createId }), "player-1");
  assert.equal(calls, 1);
});

test("remote identity normalization never invents a missing player ID", () => {
  assert.throws(
    () => createPlayerIdentity({ nickname: "Missing id" }),
    /playerId must be a non-empty string/,
  );
});

test("storage failure keeps the single generated identity", () => {
  let calls = 0;
  const storage = {
    getItem: () => null,
    setItem: () => { throw new Error("blocked"); },
  };
  assert.equal(getOrCreatePlayerId({ storage, createId: () => `player-${++calls}` }), "player-1");
  assert.equal(calls, 1);
});

test("course descriptor changes when gameplay content changes", () => {
  const descriptor = createCourseDescriptor(course);
  assert.equal(courseMatchesDescriptor(course, descriptor), true);
  assert.equal(courseMatchesDescriptor({ ...course, holes: [{ ...course.holes[0], par: 3 }] }, descriptor), false);
});

test("host creates a lobby without transport identities in room state", () => {
  const state = createRoomState({ roomId: "ABC123", hostPlayer: alice });
  assert.equal(state.hostPlayerId, alice.playerId);
  assert.equal(state.players[0].playerId, alice.playerId);
  assert.equal("peerId" in state.players[0], false);
  assert.equal(state.phase, ROOM_PHASE.LOBBY);
});

test("course changes clear every ready flag", () => {
  let state = createRoomState({ roomId: "ABC123", hostPlayer: alice });
  state = addPlayerToRoom(state, bob);
  state = command(state, alice.playerId, { type: ROOM_COMMAND.SET_COURSE, course: createCourseDescriptor(course) });
  state = command(state, alice.playerId, { type: ROOM_COMMAND.SET_READY, ready: true });
  state = command(state, bob.playerId, { type: ROOM_COMMAND.SET_READY, ready: true });
  assert.equal(canStartRoom(state), true);
  state = command(state, alice.playerId, { type: ROOM_COMMAND.SET_COURSE, course: createCourseDescriptor({ ...course, name: "Practice 2" }) });
  assert.deepEqual(state.players.map((player) => player.ready), [false, false]);
});

test("only host can select the shared course", () => {
  let state = createRoomState({ roomId: "ABC123", hostPlayer: alice });
  state = addPlayerToRoom(state, bob);
  assert.throws(
    () => command(state, bob.playerId, { type: ROOM_COMMAND.SET_COURSE, course: createCourseDescriptor(course) }),
    (error) => error instanceof RoomCommandError && error.code === "HOST_ONLY",
  );
});

test("room cannot start until a course is loaded and every connected player is ready", () => {
  let state = createRoomState({ roomId: "ABC123", hostPlayer: alice });
  state = addPlayerToRoom(state, bob);
  assert.equal(canStartRoom(state), false);
  state = command(state, alice.playerId, { type: ROOM_COMMAND.SET_COURSE, course: createCourseDescriptor(course) });
  state = command(state, alice.playerId, { type: ROOM_COMMAND.SET_READY, ready: true });
  assert.equal(canStartRoom(state), false);
  state = command(state, bob.playerId, { type: ROOM_COMMAND.SET_READY, ready: true });
  assert.equal(canStartRoom(state), true);
  state = command(state, alice.playerId, { type: ROOM_COMMAND.START });
  assert.equal(state.phase, ROOM_PHASE.STARTING);
});

test("host can start a private room alone after selecting a course and readying up", () => {
  let state = createRoomState({ roomId: "SOLO01", hostPlayer: alice });
  state = command(state, alice.playerId, { type: ROOM_COMMAND.SET_COURSE, course: createCourseDescriptor(course) });
  assert.equal(canStartRoom(state), false);
  state = command(state, alice.playerId, { type: ROOM_COMMAND.SET_READY, ready: true });
  assert.equal(canStartRoom(state), true);
  state = command(state, alice.playerId, { type: ROOM_COMMAND.START });
  assert.equal(state.phase, ROOM_PHASE.STARTING);
});
