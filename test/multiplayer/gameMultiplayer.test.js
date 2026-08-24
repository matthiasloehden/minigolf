import test from "node:test";
import assert from "node:assert/strict";

import { GameMultiplayer } from "../../src/lib/multiplayer/GameMultiplayer.js";
import {
  InMemoryNetwork,
  InMemoryTransport,
} from "../../src/lib/multiplayer/transport/InMemoryTransport.js";

function state({
  hole = 0,
  position = [0, 0, 0],
  shots = [0],
  completed = false,
  color = "#FF0000",
} = {}) {
  return { hole, position, shots, completed, color };
}

test("peers exchange current player state when they join", async () => {
  const network = new InMemoryNetwork();
  const aliceRemote = new Map();
  const bobRemote = new Map();

  const alice = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state({ color: "#AA0000" }),
    onRemoteState: (peerId, value) => aliceRemote.set(peerId, value),
  });
  const bob = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state({ color: "#00AA00" }),
    onRemoteState: (peerId, value) => bobRemote.set(peerId, value),
  });

  await alice.connect({ roomId: "room", peerId: "alice" });
  await bob.connect({ roomId: "room", peerId: "bob" });

  assert.equal(aliceRemote.get("bob").color, "#00AA00");
  assert.equal(bobRemote.get("alice").color, "#AA0000");
});

test("ball positions are throttled without delaying reliable state", async () => {
  const network = new InMemoryNetwork();
  let now = 1_000;
  let bobState = null;

  const alice = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state(),
    now: () => now,
    realtimeIntervalMs: 100,
  });
  const bob = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state(),
    onRemoteState: (_peerId, value) => {
      bobState = value;
    },
  });

  await alice.connect({ roomId: "room", peerId: "alice" });
  await bob.connect({ roomId: "room", peerId: "bob" });

  assert.equal(alice.publishBallPosition([1, 0, 0], 0), true);
  assert.deepEqual(bobState.position, [1, 0, 0]);

  now += 50;
  assert.equal(alice.publishBallPosition([2, 0, 0], 0), false);
  assert.deepEqual(bobState.position, [1, 0, 0]);

  now += 50;
  assert.equal(alice.publishBallPosition([3, 0, 0], 0), true);
  assert.deepEqual(bobState.position, [3, 0, 0]);
});

test("disconnect removes the remote player", async () => {
  const network = new InMemoryNetwork();
  const removed = [];

  const alice = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state(),
    onRemoteLeft: (peerId) => removed.push(peerId),
  });
  const bob = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state(),
  });

  await alice.connect({ roomId: "room", peerId: "alice" });
  await bob.connect({ roomId: "room", peerId: "bob" });
  await bob.disconnect();

  assert.deepEqual(removed, ["bob"]);
});

test("realtime ball updates carry monotonic sequence numbers and ignore stale packets", async () => {
  const network = new InMemoryNetwork();
  let now = 1_000;
  const received = [];

  const alice = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state(),
    now: () => now,
    realtimeIntervalMs: 0,
  });
  const bob = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state(),
    onRemoteState: (_peerId, value) => received.push(value),
  });

  await alice.connect({ roomId: "room", peerId: "alice" });
  await bob.connect({ roomId: "room", peerId: "bob" });

  received.length = 0;
  alice.publishBallPosition([1, 0, 0], 0);
  now += 100;
  alice.publishBallPosition([2, 0, 0], 0);

  const latest = received.at(-1);
  assert.equal(latest.sequence, 2);
  assert.equal(latest.sampledAt, 1_100);
  assert.deepEqual(latest.position, [2, 0, 0]);

  alice.session.sendRealtime("game.ball-position", {
    position: [99, 0, 0],
    hole: 0,
    sequence: 1,
    sampledAt: 1_050,
  });

  assert.deepEqual(received.at(-1).position, [2, 0, 0]);
});

test("forced final ball position bypasses the realtime throttle", async () => {
  const network = new InMemoryNetwork();
  let now = 1_000;
  let bobState = null;

  const alice = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state(),
    now: () => now,
    realtimeIntervalMs: 100,
  });
  const bob = new GameMultiplayer({
    transport: new InMemoryTransport(network),
    getLocalState: () => state(),
    onRemoteState: (_peerId, value) => {
      bobState = value;
    },
  });

  await alice.connect({ roomId: "room", peerId: "alice" });
  await bob.connect({ roomId: "room", peerId: "bob" });

  assert.equal(alice.publishBallPosition([1, 0, 0], 0), true);
  now += 20;
  assert.equal(alice.publishBallPosition([2, 0, 0], 0), false);
  assert.equal(alice.publishBallPosition([3, 0, 0], 0, { force: true }), true);
  assert.deepEqual(bobState.position, [3, 0, 0]);
  assert.equal(bobState.sequence, 2);
});
