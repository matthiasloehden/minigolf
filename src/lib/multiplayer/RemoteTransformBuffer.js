const DEFAULT_INTERPOLATION_MS = 110;
const MIN_INTERPOLATION_MS = 70;
const MAX_INTERPOLATION_MS = 150;

/**
 * Smooths sparse remote transforms without extrapolating beyond the newest
 * sample. Sequence numbers make unordered realtime delivery harmless.
 */
export class RemoteTransformBuffer {
  constructor({
    position,
    sequence = 0,
    sampledAt = null,
    now = defaultNow,
    defaultInterpolationMs = DEFAULT_INTERPOLATION_MS,
    minInterpolationMs = MIN_INTERPOLATION_MS,
    maxInterpolationMs = MAX_INTERPOLATION_MS,
  }) {
    this.now = now;
    this.defaultInterpolationMs = positiveDuration(
      defaultInterpolationMs,
      "defaultInterpolationMs",
    );
    this.minInterpolationMs = positiveDuration(
      minInterpolationMs,
      "minInterpolationMs",
    );
    this.maxInterpolationMs = positiveDuration(
      maxInterpolationMs,
      "maxInterpolationMs",
    );
    if (this.minInterpolationMs > this.maxInterpolationMs) {
      throw new RangeError("minInterpolationMs cannot exceed maxInterpolationMs");
    }

    const initial = normalizePosition(position);
    this.from = initial;
    this.target = initial;
    this.sequence = normalizeInitialSequence(sequence);
    this.sampledAt = normalizeOptionalSampleTime(sampledAt);
    this.startedAt = this.now();
    this.duration = this.defaultInterpolationMs;
  }

  push({ position, sequence, sampledAt = null }) {
    const nextSequence = normalizeSequence(sequence);
    if (nextSequence <= this.sequence) return false;

    const receivedAt = this.now();
    const nextSampledAt = normalizeOptionalSampleTime(sampledAt);
    this.from = this.sample(receivedAt);
    this.target = normalizePosition(position);
    this.duration = this._durationFor(this.sampledAt, nextSampledAt);
    this.sampledAt = nextSampledAt;
    this.sequence = nextSequence;
    this.startedAt = receivedAt;
    return true;
  }

  sample(at = this.now()) {
    const elapsed = Math.max(0, at - this.startedAt);
    const progress = Math.min(elapsed / this.duration, 1);
    const eased = progress * progress * (3 - 2 * progress);
    return this.from.map((value, index) =>
      value + (this.target[index] - value) * eased,
    );
  }

  _durationFor(previousSampledAt, nextSampledAt) {
    if (
      previousSampledAt === null ||
      nextSampledAt === null ||
      nextSampledAt <= previousSampledAt
    ) {
      return this.defaultInterpolationMs;
    }

    return Math.min(
      Math.max(nextSampledAt - previousSampledAt, this.minInterpolationMs),
      this.maxInterpolationMs,
    );
  }
}

function normalizePosition(value) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every(Number.isFinite)
  ) {
    throw new TypeError("Position must contain three finite numbers");
  }
  return [...value];
}

function normalizeSequence(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError("Sequence must be a positive integer");
  }
  return value;
}

function normalizeInitialSequence(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError("Initial sequence must be a non-negative integer");
  }
  return value;
}

function normalizeOptionalSampleTime(value) {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError("Sample time must be a non-negative finite number");
  }
  return value;
}

function positiveDuration(value, name) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive number`);
  }
  return value;
}

function defaultNow() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}
