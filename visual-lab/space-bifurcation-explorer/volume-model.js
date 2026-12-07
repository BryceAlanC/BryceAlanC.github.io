// Material-volume sampling for the Lorenz flow. Coordinates evolve numerically;
// the displayed volume fraction follows the exact constant-divergence formula.
const SIGMA = 10;
const B = 8 / 3;
const RATE = SIGMA + 1 + B;
const MAX_POINTS = 1_000_000;
const MAX_CACHE_BYTES = 256 * 1024 * 1024;

function positive(value, name) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be finite and positive.`);
  }
  return value;
}

function nonnegative(value, name) {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and nonnegative.`);
  }
  return value;
}

function count(value, minimum, name) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be an integer of at least ${minimum}.`);
  }
  return value;
}

export function trappingEllipsoid(r) {
  positive(r, "r");
  const c = Math.min(2 * SIGMA, 2, B);
  const K = 4 * SIGMA * B * r * r / c;
  const R = 1.05 * K;
  const center = [0, 0, 2 * r];
  const axes = [Math.sqrt(R / r), Math.sqrt(R / SIGMA), Math.sqrt(R / SIGMA)];
  const initialVolume = 4 * Math.PI / 3 * axes[0] * axes[1] * axes[2];
  if (![K, R, ...axes, initialVolume].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError("r is outside the representable range for this ellipsoid.");
  }
  const bounds = axes.map((axis, index) => [center[index] - axis, center[index] + axis]);
  return { r, sigma: SIGMA, b: B, c, K, R, center, axes, bounds, initialVolume, rate: RATE };
}

export function volumeFraction(t) {
  nonnegative(t, "Time");
  return Math.exp(-RATE * t);
}

// A fixed-seed PRNG makes resetting/rebuilding a parameter repeatable. Uniform
// direction and radius U^(1/3) sample the solid ellipsoid uniformly in volume.
function randomGenerator() {
  let state = 0x4c6f7265;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedVolume(r, { latitudes = 40, longitudes = 80, interiorCount = 700 } = {}) {
  const ellipsoid = trappingEllipsoid(r);
  count(latitudes, 3, "latitudes");
  count(longitudes, 3, "longitudes");
  count(interiorCount, 0, "interiorCount");
  const surfaceCount = 2 + (latitudes - 1) * longitudes;
  const pointCount = surfaceCount + interiorCount;
  if (!Number.isSafeInteger(pointCount) || pointCount > MAX_POINTS) {
    throw new RangeError(`A volume sample may contain at most ${MAX_POINTS} points.`);
  }
  const positions = new Float64Array(pointCount * 3);
  const colors = new Float32Array(pointCount);
  const initialRadius = new Float32Array(pointCount);
  const [a, b, c] = ellipsoid.axes;
  const centerZ = ellipsoid.center[2];
  function addPoint(index, x, y, z, radius) {
    positions[3 * index] = a * x;
    positions[3 * index + 1] = b * y;
    positions[3 * index + 2] = centerZ + c * z;
    colors[index] = Math.max(0, Math.min(1, (z + 1) / 2));
    initialRadius[index] = radius;
  }
  addPoint(0, 0, 0, 1, 1);
  for (let latitude = 1; latitude < latitudes; latitude++) {
    const theta = Math.PI * latitude / latitudes;
    const radius = Math.sin(theta);
    const z = Math.cos(theta);
    for (let longitude = 0; longitude < longitudes; longitude++) {
      const phi = 2 * Math.PI * longitude / longitudes;
      addPoint(1 + (latitude - 1) * longitudes + longitude,
        radius * Math.cos(phi), radius * Math.sin(phi), z, 1);
    }
  }
  const south = surfaceCount - 1;
  addPoint(south, 0, 0, -1, 1);
  const random = randomGenerator();
  for (let index = surfaceCount; index < pointCount; index++) {
    const radius = Math.cbrt(random());
    const height = 2 * random() - 1;
    const phi = 2 * Math.PI * random();
    const planar = radius * Math.sqrt(Math.max(0, 1 - height * height));
    addPoint(index, planar * Math.cos(phi), planar * Math.sin(phi), radius * height, radius);
  }

  // One shared vertex at each pole avoids zero-area cap triangles. All faces
  // have outward winding in the initial ellipsoid, with no seam duplicates.
  const triangles = new Uint32Array(6 * longitudes * (latitudes - 1));
  let cursor = 0;
  function triangle(a, b, c) {
    triangles[cursor++] = a;
    triangles[cursor++] = b;
    triangles[cursor++] = c;
  }
  for (let longitude = 0; longitude < longitudes; longitude++) {
    const next = (longitude + 1) % longitudes;
    triangle(0, 1 + longitude, 1 + next);
    for (let latitude = 1; latitude < latitudes - 1; latitude++) {
      const a = 1 + (latitude - 1) * longitudes + longitude;
      const b = 1 + (latitude - 1) * longitudes + next;
      const c = a + longitudes;
      const d = b + longitudes;
      triangle(a, c, b);
      triangle(b, c, d);
    }
    const last = 1 + (latitudes - 2) * longitudes;
    triangle(last + longitude, south, last + next);
  }

  // Sparse reference curves retain every point along each chosen curve.
  const lines = [];
  const meridians = Math.min(12, longitudes);
  for (let k = 0; k < meridians; k++) {
    const longitude = Math.floor(k * longitudes / meridians);
    const line = new Uint32Array(latitudes + 1);
    line[0] = 0;
    for (let latitude = 1; latitude < latitudes; latitude++) {
      line[latitude] = 1 + (latitude - 1) * longitudes + longitude;
    }
    line[latitudes] = south;
    lines.push(line);
  }
  const chosenLatitudes = new Set();
  for (let k = 1; k < 8; k++) {
    const latitude = Math.round(k * latitudes / 8);
    if (latitude > 0 && latitude < latitudes) chosenLatitudes.add(latitude);
  }
  for (const latitude of chosenLatitudes) {
    const line = new Uint32Array(longitudes + 1);
    for (let longitude = 0; longitude <= longitudes; longitude++) {
      line[longitude] = 1 + (latitude - 1) * longitudes + longitude % longitudes;
    }
    lines.push(line);
  }
  return { ellipsoid, positions, surfaceCount, triangles, lines, colors, initialRadius, pointCount };
}

function validatePositions(positions) {
  if (!(positions instanceof Float64Array) || positions.length % 3 !== 0) {
    throw new TypeError("positions must be a Float64Array of xyz triples.");
  }
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) throw new RangeError("Every coordinate must be finite.");
  }
}

function stepCount(duration, maxStep) {
  const steps = duration === 0 ? 0 : Math.max(1, Math.ceil(duration / maxStep));
  if (!Number.isSafeInteger(steps)) throw new RangeError("The requested integration has too many steps.");
  return steps;
}

// All Runge-Kutta stages are scalars. No arrays or field vectors are allocated
// in this inner loop; every point advances to the same physical end time.
function advanceUnchecked(positions, r, duration, maxStep) {
  const steps = stepCount(duration, maxStep);
  if (steps === 0) return;
  const h = duration / steps;
  const half = h / 2;
  const sixth = h / 6;
  for (let step = 0; step < steps; step++) {
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2];
      const k1x = SIGMA * (y - x), k1y = x * (r - z) - y, k1z = x * y - B * z;
      const x2 = x + half * k1x, y2 = y + half * k1y, z2 = z + half * k1z;
      const k2x = SIGMA * (y2 - x2), k2y = x2 * (r - z2) - y2, k2z = x2 * y2 - B * z2;
      const x3 = x + half * k2x, y3 = y + half * k2y, z3 = z + half * k2z;
      const k3x = SIGMA * (y3 - x3), k3y = x3 * (r - z3) - y3, k3z = x3 * y3 - B * z3;
      const x4 = x + h * k3x, y4 = y + h * k3y, z4 = z + h * k3z;
      const k4x = SIGMA * (y4 - x4), k4y = x4 * (r - z4) - y4, k4z = x4 * y4 - B * z4;
      positions[i] = x + sixth * (k1x + 2 * k2x + 2 * k3x + k4x);
      positions[i + 1] = y + sixth * (k1y + 2 * k2y + 2 * k3y + k4y);
      positions[i + 2] = z + sixth * (k1z + 2 * k2z + 2 * k3z + k4z);
    }
  }
}

export function advanceVolume(positions, r, duration, maxStep = 0.001) {
  positive(r, "r");
  nonnegative(duration, "Duration");
  positive(maxStep, "Maximum step");
  validatePositions(positions);
  advanceUnchecked(positions, r, duration, maxStep);
  // Detect numerical failure once after the requested batch, not at every step.
  validatePositions(positions);
  return positions;
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  const error = new Error("Volume-frame calculation was cancelled.");
  error.name = "AbortError";
  throw error;
}

export async function buildVolumeFrames(r, {
  duration = 1, frameStep = 0.005, maxStep = 0.001, signal,
  latitudes = 40, longitudes = 80, interiorCount = 700
} = {}) {
  nonnegative(duration, "Duration");
  positive(frameStep, "Frame step");
  positive(maxStep, "Maximum step");
  if (signal !== undefined && (!signal || typeof signal.aborted !== "boolean" ||
      typeof signal.addEventListener !== "function")) {
    throw new TypeError("signal must be an AbortSignal.");
  }
  throwIfAborted(signal);
  const seed = seedVolume(r, { latitudes, longitudes, interiorCount });
  const ratio = duration / frameStep;
  const rounded = Math.round(ratio);
  // Do not invent a zero-length extra endpoint frame when an exact-looking
  // decimal ratio (for example 0.07 / 0.01) rounds slightly above an integer.
  const intervals = duration === 0 ? 0 : Math.max(1,
    Math.abs(ratio - rounded) <= 16 * Number.EPSILON * Math.max(1, ratio)
      ? rounded : Math.ceil(ratio));
  if (!Number.isSafeInteger(intervals) ||
      (intervals + 1) * seed.positions.length * Float32Array.BYTES_PER_ELEMENT > MAX_CACHE_BYTES) {
    throw new RangeError("The requested frame cache exceeds 256 MiB.");
  }
  const times = new Float64Array(intervals + 1);
  const frames = new Array(intervals + 1);
  // Keep seed.positions unchanged: callers use it for the fixed reference E.
  const state = seed.positions.slice();
  function snapshot() {
    const frame = Float32Array.from(state);
    for (let i = 0; i < frame.length; i++) {
      if (!Number.isFinite(frame[i])) throw new RangeError("The volume integration produced nonfinite coordinates.");
    }
    return frame;
  }
  frames[0] = snapshot();
  for (let index = 1; index <= intervals; index++) {
    throwIfAborted(signal);
    const t = index === intervals ? duration : index * frameStep;
    advanceUnchecked(state, r, t - times[index - 1], maxStep);
    times[index] = t;
    frames[index] = snapshot();
    if (index % 4 === 0) {
      await new Promise(resolve => setTimeout(resolve, 0));
      throwIfAborted(signal);
    }
  }
  throwIfAborted(signal);
  return { ...seed, frames, times };
}
