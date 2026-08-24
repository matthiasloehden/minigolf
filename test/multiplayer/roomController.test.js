import test from "node:test";
import assert from "node:assert/strict";

import { createCourseDescriptor } from "../../src/lib/multiplayer/courseDescriptor.js";
import { RoomController, ROOM_MESSAGE } from "../../src/lib/multiplayer/room/RoomController.js";
import { ROOM_COMMAND } from "../../src/lib/multiplayer/room/roomCommands.js";
import { ROOM_PHASE } from "../../src/lib/multiplayer/room/roomState.js";
import { InMemoryNetwork, InMemoryTransport } from "../../src/lib/multiplayer/transport/InMemoryTransport.js";
import { CONNECTION_STATE } from "../../src/lib/multiplayer/transport/MultiplayerTransport.js";

const course = createCourseDescriptor({
  id: "practice",
  name: "Practice",
  holes: [{ par: 2, controlPoints: [], blocks: [] }],
});

function player(playerId, name) {
  return { playerId, name, color: "#123456", avatarUrl: null };
}

class DelayedDiscoveryTransport extends InMemoryTransport {
  async connect({ roomId, peerId }) {
    this.roomId = roomId;
    this.peerId = peerId;
    this._setState(CONNECTION_STATE.CONNECTING);
    this._setState(CONNECTION_STATE.CONNECTED);
    return { peerId };
  }

  discoverPeers() {
    this.network.join(this);
  }

  sendReliable(message, options = {}) {
    if (!this.network.rooms.get(this.roomId)?.has(this.peerId)) return;
    super.sendReliable(message, options);
  }
}

function controller(network, { playerId, name, isHost = false, maxPlayers, createId } = {}) {
  return new RoomController({
    transport: new InMemoryTransport(network),
    player: player(playerId, name),
    isHost,
    maxPlayers,
    createId: createId ?? (() => crypto.randomUUID()),
    joinTimeoutMs: 50,
  });
}

test("host and joiner converge on canonical room state", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });

  assert.deepEqual(host.state, guest.state);
  assert.deepEqual(host.state.players.map((value) => value.playerId), ["alice", "bob"]);
  assert.equal(host.peerByPlayer.get("bob"), "peer-b");
  assert.equal(guest.peerByPlayer.get("alice"), "peer-a");
  assert.equal(JSON.stringify(host.state).includes("peer-a"), false);
});

test("guest commands are validated and applied by host authority", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });

  host.setCourse(course);
  guest.setReady(true);
  assert.equal(host.state.players.find((value) => value.playerId === "bob").ready, true);
  assert.deepEqual(host.state, guest.state);
});

test("host-only command from guest is rejected without changing state", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  const errors = [];
  guest.onError((error) => errors.push(error));
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });
  const revision = host.state.revision;

  guest.setCourse(course);
  assert.equal(host.state.revision, revision);
  assert.equal(errors.at(-1)?.code, "HOST_ONLY");
});

test("duplicate reliable command IDs are reduced once", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });
  host.setCourse(course);
  const revision = host.state.revision;
  const payload = { commandId: "same-command", actorPlayerId: "bob", command: { type: ROOM_COMMAND.SET_READY, ready: true } };
  guest.session.sendReliable(ROOM_MESSAGE.COMMAND, payload, { to: "peer-a" });
  guest.session.sendReliable(ROOM_MESSAGE.COMMAND, payload, { to: "peer-a" });
  assert.equal(host.state.revision, revision + 1);
});

test("room capacity rejection prevents third player from joining", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true, maxPlayers: 2 });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  const third = controller(network, { playerId: "charlie", name: "Charlie" });
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });
  await assert.rejects(
    () => third.connect({ roomId: "ABC123", peerId: "peer-c" }),
    (error) => error.code === "ROOM_FULL",
  );
  assert.equal(host.state.players.length, 2);
});

test("guest leaving is removed from canonical state", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });
  await guest.disconnect();
  assert.deepEqual(host.state.players.map((value) => value.playerId), ["alice"]);
});

test("all peers observe room start after ready checks", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });
  host.setCourse(course);
  host.setReady(true);
  guest.setReady(true);
  host.start();
  assert.equal(host.state.phase, ROOM_PHASE.STARTING);
  assert.equal(guest.state.phase, ROOM_PHASE.STARTING);
});

test("state from a non-authority peer is ignored", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });
  const original = structuredClone(host.state);
  const forged = { ...original, revision: 999, phase: ROOM_PHASE.STARTING };
  guest.session.sendReliable(ROOM_MESSAGE.STATE, { state: forged }, { to: "peer-a" });
  assert.deepEqual(host.state, original);
});

test("host never adopts a forged authority change from a guest", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });

  const original = structuredClone(host.state);
  const forged = {
    ...original,
    revision: original.revision + 100,
    hostPlayerId: "bob",
  };
  guest.session.sendReliable(ROOM_MESSAGE.STATE, { state: forged }, { to: "peer-a" });

  assert.deepEqual(host.state, original);
});

test("clients keep the established host until host migration is implemented", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const guest = controller(network, { playerId: "bob", name: "Bob" });
  const third = controller(network, { playerId: "charlie", name: "Charlie" });
  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  await guest.connect({ roomId: "ABC123", peerId: "peer-b" });
  await third.connect({ roomId: "ABC123", peerId: "peer-c" });

  const original = structuredClone(guest.state);
  const forged = {
    ...original,
    revision: original.revision + 100,
    hostPlayerId: "charlie",
  };
  third.session.sendReliable(ROOM_MESSAGE.STATE, { state: forged }, { to: "peer-b" });

  assert.deepEqual(guest.state, original);
});

test("join handshake recovers when peer discovery happens after connect", async () => {
  const network = new InMemoryNetwork();
  const host = controller(network, { playerId: "alice", name: "Alice", isHost: true });
  const delayedTransport = new DelayedDiscoveryTransport(network);
  const guest = new RoomController({
    transport: delayedTransport,
    player: player("bob", "Bob"),
    joinTimeoutMs: 100,
  });

  await host.connect({ roomId: "ABC123", peerId: "peer-a" });
  const joining = guest.connect({ roomId: "ABC123", peerId: "peer-b" });
  delayedTransport.discoverPeers();
  await joining;

  assert.deepEqual(host.state.players.map((value) => value.playerId), ["alice", "bob"]);
  assert.deepEqual(guest.state, host.state);
});
