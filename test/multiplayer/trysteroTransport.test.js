import test from "node:test";
import assert from "node:assert/strict";

import {
  CONNECTION_STATE,
  DELIVERY,
} from "../../src/lib/multiplayer/transport/MultiplayerTransport.js";
import { TrysteroTransport } from "../../src/lib/multiplayer/transport/TrysteroTransport.js";

function createFakeTrystero({ selfId = "local-peer" } = {}) {
  const actions = new Map();
  const sends = [];
  let leaveCalls = 0;

  const room = {
    onPeerJoin: null,
    onPeerLeave: null,
    makeAction(name) {
      const action = {
        onMessage: null,
        async send(data, options) {
          sends.push({ name, data, options });
        },
      };
      actions.set(name, action);
      return action;
    },
    async leave() {
      leaveCalls += 1;
    },
  };

  return {
    module: {
      selfId,
      joinRoom(config, roomId) {
        room.config = config;
        room.roomId = roomId;
        return room;
      },
    },
    room,
    actions,
    sends,
    get leaveCalls() {
      return leaveCalls;
    },
  };
}

function createConnectivityTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    removeEventListener(type, handler) {
      if (listeners.get(type) === handler) {
        listeners.delete(type);
      }
    },
    dispatch(type) {
      listeners.get(type)?.();
    },
    has(type) {
      return listeners.has(type);
    },
  };
}

test("connect maps Trystero's generated identity onto the transport contract", async () => {
  const fake = createFakeTrystero({ selfId: "trystero-peer" });
  const transport = new TrysteroTransport({
    appId: "minigolf-test",
    roomConfig: { password: "room-secret" },
    loadTrystero: async () => fake.module,
  });

  const connection = await transport.connect({ roomId: "friends", peerId: "requested-id" });

  assert.deepEqual(connection, { peerId: "trystero-peer" });
  assert.equal(transport.state, CONNECTION_STATE.CONNECTED);
  assert.equal(fake.room.roomId, "friends");
  assert.deepEqual(fake.room.config, {
    appId: "minigolf-test",
    password: "room-secret",
  });
});

test("reliable and realtime actions preserve delivery metadata", async () => {
  const fake = createFakeTrystero();
  const transport = new TrysteroTransport({
    appId: "minigolf-test",
    loadTrystero: async () => fake.module,
  });
  const received = [];
  transport.onMessage((event) => received.push(event));
  await transport.connect({ roomId: "friends" });

  fake.actions.get("mg-rel-v1").onMessage({ message: 1 }, { peerId: "friend" });
  fake.actions.get("mg-rt-v1").onMessage({ position: [1, 2, 3] }, { peerId: "friend" });

  assert.deepEqual(received, [
    { data: { message: 1 }, delivery: DELIVERY.RELIABLE, from: "friend" },
    { data: { position: [1, 2, 3] }, delivery: DELIVERY.REALTIME, from: "friend" },
  ]);
});

test("targeted sends are mapped to Trystero action options", async () => {
  const fake = createFakeTrystero();
  const transport = new TrysteroTransport({
    appId: "minigolf-test",
    loadTrystero: async () => fake.module,
  });
  await transport.connect({ roomId: "friends" });

  await transport.sendReliable({ type: "snapshot" }, { to: "friend" });
  await transport.sendRealtime({ position: [1, 0, 2] });

  assert.deepEqual(fake.sends, [
    {
      name: "mg-rel-v1",
      data: { type: "snapshot" },
      options: { target: "friend" },
    },
    {
      name: "mg-rt-v1",
      data: { position: [1, 0, 2] },
      options: undefined,
    },
  ]);
});

test("peer lifecycle events are forwarded without Trystero details", async () => {
  const fake = createFakeTrystero();
  const transport = new TrysteroTransport({
    appId: "minigolf-test",
    loadTrystero: async () => fake.module,
  });
  const joined = [];
  const left = [];
  transport.onPeerJoined((peerId) => joined.push(peerId));
  transport.onPeerLeft((peerId) => left.push(peerId));
  await transport.connect({ roomId: "friends" });

  fake.room.onPeerJoin("friend");
  fake.room.onPeerLeave("friend");

  assert.deepEqual(joined, ["friend"]);
  assert.deepEqual(left, ["friend"]);
});

test("browser connectivity changes expose reconnecting state", async () => {
  const fake = createFakeTrystero();
  const connectivity = createConnectivityTarget();
  const transport = new TrysteroTransport({
    appId: "minigolf-test",
    loadTrystero: async () => fake.module,
    connectivityTarget: connectivity,
  });
  const states = [];
  transport.onStateChanged((state) => states.push(state));
  await transport.connect({ roomId: "friends" });

  connectivity.dispatch("offline");
  assert.equal(transport.state, CONNECTION_STATE.RECONNECTING);

  connectivity.dispatch("online");
  assert.equal(transport.state, CONNECTION_STATE.CONNECTED);
  assert.deepEqual(states, [
    CONNECTION_STATE.CONNECTING,
    CONNECTION_STATE.CONNECTED,
    CONNECTION_STATE.RECONNECTING,
    CONNECTION_STATE.CONNECTED,
  ]);
});

test("disconnect leaves the room and removes browser listeners", async () => {
  const fake = createFakeTrystero();
  const connectivity = createConnectivityTarget();
  const transport = new TrysteroTransport({
    appId: "minigolf-test",
    loadTrystero: async () => fake.module,
    connectivityTarget: connectivity,
  });
  await transport.connect({ roomId: "friends" });

  await transport.disconnect();

  assert.equal(fake.leaveCalls, 1);
  assert.equal(transport.state, CONNECTION_STATE.DISCONNECTED);
  assert.equal(connectivity.has("online"), false);
  assert.equal(connectivity.has("offline"), false);
  assert.equal(fake.room.onPeerJoin, null);
  assert.equal(fake.room.onPeerLeave, null);
  assert.equal(fake.actions.get("mg-rel-v1").onMessage, null);
  assert.equal(fake.actions.get("mg-rt-v1").onMessage, null);
});

test("failed Trystero initialization cleans up transport state", async () => {
  const transport = new TrysteroTransport({
    appId: "minigolf-test",
    loadTrystero: async () => {
      throw new Error("module failed");
    },
  });

  await assert.rejects(
    transport.connect({ roomId: "friends" }),
    /module failed/,
  );
  assert.equal(transport.state, CONNECTION_STATE.DISCONNECTED);
  assert.throws(
    () => transport.sendReliable({}),
    /not connected/,
  );
});

test("disconnect still clears local state when Trystero leave fails", async () => {
  const fake = createFakeTrystero();
  fake.room.leave = async () => {
    throw new Error("leave failed");
  };
  const transport = new TrysteroTransport({
    appId: "minigolf-test",
    loadTrystero: async () => fake.module,
  });
  await transport.connect({ roomId: "friends" });

  await assert.rejects(transport.disconnect(), /leave failed/);

  assert.equal(transport.state, CONNECTION_STATE.DISCONNECTED);
  assert.equal(transport.peerId, null);
  assert.throws(() => transport.sendReliable({}), /not connected/);
});
