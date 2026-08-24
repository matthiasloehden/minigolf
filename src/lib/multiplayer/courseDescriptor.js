/**
 * Course descriptors are small room metadata. The version hash is for mismatch
 * detection, not security; authoritative course validation belongs on a server.
 */
export function createCourseDescriptor(course) {
  if (!course || typeof course !== "object" || !Array.isArray(course.holes)) {
    throw new TypeError("A playable course with holes is required");
  }

  const sourceId = getCourseSourceId(course);
  const gameplay = {
    theme: course.theme ?? "clear",
    holes: course.holes.map((hole) => ({
      par: Number.isFinite(hole.par) ? hole.par : 0,
      controlPoints: hole.controlPoints ?? [],
      blocks: hole.blocks ?? [],
    })),
  };

  return {
    sourceId,
    name: String(course.name || "Untitled Course").slice(0, 80),
    author: String(course.author || "Unknown Player").slice(0, 80),
    totalHoles: course.holes.length,
    totalPar: course.holes.reduce(
      (total, hole) => total + (Number.isFinite(hole.par) ? hole.par : 0),
      0,
    ),
    version: fnv1a(stableStringify(gameplay)),
  };
}

export function getCourseSourceId(course) {
  if (!course || typeof course !== "object") {
    throw new TypeError("Course must be an object");
  }
  return String(course.id ?? `builtin:${slugify(course.name || "course")}`);
}

export function courseMatchesDescriptor(course, descriptor) {
  if (!descriptor) return false;
  try {
    const actual = createCourseDescriptor(course);
    return actual.sourceId === descriptor.sourceId && actual.version === descriptor.version;
  } catch {
    return false;
  }
}

export function normalizeCourseDescriptor(value) {
  if (!value || typeof value !== "object") {
    throw new TypeError("Course descriptor must be an object");
  }
  if (!isShortString(value.sourceId, 256) || !isShortString(value.version, 32)) {
    throw new TypeError("Course descriptor has invalid identity fields");
  }
  if (!Number.isSafeInteger(value.totalHoles) || value.totalHoles < 1) {
    throw new TypeError("Course descriptor must contain at least one hole");
  }
  if (!Number.isFinite(value.totalPar) || value.totalPar < 0) {
    throw new TypeError("Course descriptor has invalid par");
  }

  return {
    sourceId: value.sourceId,
    name: isShortString(value.name, 80) ? value.name : "Untitled Course",
    author: isShortString(value.author, 80) ? value.author : "Unknown Player",
    totalHoles: value.totalHoles,
    totalPar: value.totalPar,
    version: value.version,
  };
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined && typeof value[key] !== "function")
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function fnv1a(input) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function slugify(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "course";
}

function isShortString(value, maxLength) {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}
