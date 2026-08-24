import test from "node:test";
import assert from "node:assert/strict";

import { GameMultiplayer } from "../../src/lib/multiplayer/GameMultiplayer.js";
import { RoomController } from "../../src/lib/multiplayer/room/RoomController.js";
import { InMemoryNetwork, InMemoryTransport } from "../../src/lib/multiplayer/transport/InMemoryTransport.js";

function roomController(network, playerId, peerId, isHost = false) {
  const controller = new RoomController({
    transport: new InMemoryTransport(network),
    player: { playerId, name: playerId, color: "#123456", avatarUrl: null },
    isHost,
    joinTimeoutMs: 50,
  });
  return { controller, connect: () => controller.connect({ roomId: "ROOM01", peerId }) };
}

function localState(color) {
  return { hole: 0, position: [0, 0, 0], shots: [0], completed: false, color };
}

test("game sync reuses the lobby session instead of opening another peer", async () => {
  const network = new InMemoryNetwork();
  const aliceRoom = roomController(network, "alice", "peer-a", true);
  const bobRoom = roomController(network, "bob", "peer-b");
  await aliceRoom.connect();
  await bobRoom.connect();

  const aliceGame = new GameMultiplayer({
    session: aliceRoom.controller.session,
    getLocalState: () => localState("#AA0000"),
  });
  const bobRemote = new Map();
  const bobGame = new GameMultiplayer({
    session: bobRoom.controller.session,
    getLocalState: () => localState("#00AA00"),
    onRemoteState: (peerId, state) => bobRemote.set(peerId, state),
  });
  await aliceGame.connect();
  await bobGame.connect();

  assert.equal(network.rooms.get("ROOM01").size, 2);
  assert.equal(bobRemote.get("peer-a").color, "#AA0000");
});

test("late game mount requests current remote state", async () => {
  const network = new InMemoryNetwork();
  const aliceRoom = roomController(network, "alice", "peer-a", true);
  const bobRoom = roomController(network, "bob", "peer-b");
  await aliceRoom.connect();
  await bobRoom.connect();

  const aliceRemote = new Map();
  const aliceGame = new GameMultiplayer({
    session: aliceRoom.controller.session,
    getLocalState: () => localState("#AA0000"),
    onRemoteState: (peerId, state) => aliceRemote.set(peerId, state),
  });
  await aliceGame.connect();
  assert.equal(aliceRemote.has("peer-b"), false);

  const bobGame = new GameMultiplayer({
    session: bobRoom.controller.session,
    getLocalState: () => localState("#00AA00"),
  });
  await bobGame.connect();
  assert.equal(aliceRemote.get("peer-b").color, "#00AA00");
});
