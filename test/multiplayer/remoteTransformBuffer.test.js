import test from "node:test";
import assert from "node:assert/strict";

import { RemoteTransformBuffer } from "../../src/lib/multiplayer/RemoteTransformBuffer.js";

test("remote transforms interpolate smoothly and reach the exact target", () => {
  let now = 0;
  const buffer = new RemoteTransformBuffer({
    position: [0, 0, 0],
    now: () => now,
    defaultInterpolationMs: 100,
  });

  assert.equal(buffer.push({ position: [10, 0, 0], sequence: 1 }), true);
  now = 50;
  assert.deepEqual(buffer.sample(), [5, 0, 0]);
  now = 100;
  assert.deepEqual(buffer.sample(), [10, 0, 0]);
  now = 200;
  assert.deepEqual(buffer.sample(), [10, 0, 0]);
});

test("remote transforms ignore stale and duplicate realtime samples", () => {
  let now = 0;
  const buffer = new RemoteTransformBuffer({ position: [0, 0, 0], now: () => now });

  assert.equal(buffer.push({ position: [1, 0, 0], sequence: 2 }), true);
  assert.equal(buffer.push({ position: [99, 0, 0], sequence: 1 }), false);
  assert.equal(buffer.push({ position: [99, 0, 0], sequence: 2 }), false);

  now = 1_000;
  assert.deepEqual(buffer.sample(), [1, 0, 0]);
});

test("remote transforms adapt interpolation duration to sender sample cadence", () => {
  let now = 0;
  const buffer = new RemoteTransformBuffer({ position: [0, 0, 0], now: () => now, sampledAt: 1_000 });

  buffer.push({ position: [10, 0, 0], sequence: 1, sampledAt: 1_100 });
  now = 50;
  assert.deepEqual(buffer.sample(), [5, 0, 0]);

  now = 100;
  buffer.push({ position: [20, 0, 0], sequence: 2, sampledAt: 1_400 });
  // 300 ms cadence is clamped to 150 ms to avoid excessive visual lag.
  now = 175;
  assert.deepEqual(buffer.sample(), [15, 0, 0]);
});
