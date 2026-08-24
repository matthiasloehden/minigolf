const PLAYER_ID_STORAGE_KEY = "minigolfmania.multiplayer.player-id";
const DEFAULT_COLOR = "#FF0000";
const MAX_NAME_LENGTH = 24;

/**
 * Returns a browser-session identity that is independent from transport peer IDs.
 * The ID is intentionally random instead of exposing an account identifier to peers.
 */
export function getOrCreatePlayerId({
  storage = globalThis.sessionStorage,
  createId = () => crypto.randomUUID(),
} = {}) {
  try {
    const existing = storage?.getItem?.(PLAYER_ID_STORAGE_KEY);
    if (isNonEmptyString(existing)) return existing;
  } catch {
    // Session storage can be unavailable in hardened/private browser contexts.
  }

  const created = createId();
  if (!isNonEmptyString(created)) {
    throw new TypeError("createId must return a non-empty string");
  }
  try {
    storage?.setItem?.(PLAYER_ID_STORAGE_KEY, created);
  } catch {
    // The in-memory identity remains valid for this page lifetime.
  }
  return created;
}

export function createPlayerIdentity({
  playerId,
  nickname,
  color,
  avatarUrl = null,
} = {}) {
  if (!isNonEmptyString(playerId)) {
    throw new TypeError("playerId must be a non-empty string");
  }

  return {
    playerId,
    name: normalizePlayerName(nickname, playerId),
    color: normalizeColor(color),
    avatarUrl: normalizeAvatarUrl(avatarUrl),
  };
}

export function normalizePlayerIdentity(value) {
  if (!value || typeof value !== "object") {
    throw new TypeError("Player identity must be an object");
  }
  return createPlayerIdentity({
    playerId: value.playerId,
    nickname: value.name,
    color: value.color,
    avatarUrl: value.avatarUrl,
  });
}

function normalizePlayerName(value, playerId) {
  const name = typeof value === "string" ? value.trim() : "";
  if (name) {
    return name.slice(0, MAX_NAME_LENGTH);
  }
  return `Player ${playerId.replace(/[^a-zA-Z0-9]/g, "").slice(-4) || "Guest"}`;
}

function normalizeColor(value) {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)
    ? value.toUpperCase()
    : DEFAULT_COLOR;
}

function normalizeAvatarUrl(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}
