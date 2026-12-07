import assert from "node:assert/strict";
import { advanceVolume, buildVolumeFrames, seedVolume, trappingEllipsoid, volumeFraction } from "./volume-model.js";

function near(actual, expected, tolerance = 1e-10) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
}
function V(x, y, z, r) {
  return r * x * x + 10 * y * y + 10 * (z - 2 * r) ** 2;
}
function Vdot(x, y, z, r) {
  return 2 * r * x * 10 * (y - x) + 20 * y * (r * x - y - x * z) +
    20 * (z - 2 * r) * (x * y - 8 / 3 * z);
}
function maximumError(a, b) {
  let maximum = 0;
  for (let i = 0; i < a.length; i++) maximum = Math.max(maximum, Math.abs(a[i] - b[i]));
  return maximum;
}

const e = trappingEllipsoid(28);
near(e.c, 2);
near(e.K, 41813.333333333336);
near(e.R, 43904);
assert.deepEqual(e.center, [0, 0, 56]);
near(e.rate, 41 / 3);
near(e.initialVolume, 4 * Math.PI / 3 * e.axes.reduce((a, b) => a * b), 1e-8);
for (let axis = 0; axis < 3; axis++) {
  near(e.bounds[axis][0], e.center[axis] - e.axes[axis]);
  near(e.bounds[axis][1], e.center[axis] + e.axes[axis]);
}
for (const t of [0, 0.05, 0.1, 0.5, 1, 2]) near(volumeFraction(t), Math.exp(-41 / 3 * t), 1e-15);
near(volumeFraction(Math.log(2) / (41 / 3)), 0.5, 1e-15);
assert.ok(volumeFraction(2) > 0);

const seed = seedVolume(28);
const repeated = seedVolume(28);
assert.deepEqual(seed.positions, repeated.positions);
assert.deepEqual(seed.colors, repeated.colors);
assert.deepEqual(seed.initialRadius, repeated.initialRadius);
assert.equal(seed.surfaceCount, 3122);
assert.equal(seed.pointCount, 3822);
let radialCubeSum = 0;
const mean = [0, 0, 0];
for (let i = 0; i < seed.pointCount; i++) {
  const [x, y, z] = seed.positions.subarray(3 * i, 3 * i + 3);
  const squaredRadius = V(x, y, z, 28) / e.R;
  near(squaredRadius, seed.initialRadius[i] ** 2, 1.3e-7);
  assert.ok(seed.colors[i] >= 0 && seed.colors[i] <= 1);
  near(seed.colors[i], ((z - e.center[2]) / e.axes[2] + 1) / 2, 3e-8);
  if (i < seed.surfaceCount) {
    near(squaredRadius, 1, 2e-15);
    assert.ok(Vdot(x, y, z, 28) <= -e.c * (e.R - e.K) + 1e-8);
  } else {
    assert.ok(squaredRadius >= 0 && squaredRadius <= 1);
    radialCubeSum += squaredRadius ** 1.5;
    mean[0] += x / e.axes[0];
    mean[1] += y / e.axes[1];
    mean[2] += (z - e.center[2]) / e.axes[2];
  }
}
near(radialCubeSum / 700, 0.5, 0.04);
for (const sum of mean) near(sum / 700, 0, 0.05);

// The shell is a closed two-manifold: every edge belongs to exactly two
// nondegenerate outward faces, including at the poles and longitude seam.
const edges = new Map();
for (let i = 0; i < seed.triangles.length; i += 3) {
  const ids = Array.from(seed.triangles.subarray(i, i + 3));
  assert.equal(new Set(ids).size, 3);
  for (const index of ids) assert.ok(index < seed.surfaceCount);
  for (let j = 0; j < 3; j++) {
    const edge = [ids[j], ids[(j + 1) % 3]].sort((a, b) => a - b).join(":");
    edges.set(edge, (edges.get(edge) || 0) + 1);
  }
  const [a, b, c] = ids.map(index => Array.from(seed.positions.subarray(3 * index, 3 * index + 3)));
  const u = b.map((value, j) => value - a[j]);
  const v = c.map((value, j) => value - a[j]);
  const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  assert.ok(Math.hypot(...cross) > 1e-9);
  const normal = [(a[0] + b[0] + c[0]) / e.axes[0] ** 2,
    (a[1] + b[1] + c[1]) / e.axes[1] ** 2,
    (a[2] + b[2] + c[2] - 3 * e.center[2]) / e.axes[2] ** 2];
  assert.ok(cross.reduce((sum, value, j) => sum + value * normal[j], 0) > 0);
}
assert.ok([...edges.values()].every(count => count === 2));
assert.equal(seed.surfaceCount - edges.size + seed.triangles.length / 3, 2);
for (const line of seed.lines) {
  assert.ok(line instanceof Uint32Array);
  assert.ok([...line].every(index => index < seed.surfaceCount));
  assert.ok(line.length === 41 || line.length === 81);
}

// Numerical transport must respect the analytic trapping bound for both
// surface and interior points at every sampled time, across the UI range.
for (const r of [12, 28, 45]) {
  const sample = seedVolume(r, { latitudes: 12, longitudes: 24, interiorCount: 50 });
  for (let i = 0; i < sample.surfaceCount; i++) {
    const [x, y, z] = sample.positions.subarray(3 * i, 3 * i + 3);
    assert.ok(Vdot(x, y, z, r) <= -sample.ellipsoid.c * (sample.ellipsoid.R - sample.ellipsoid.K) + 1e-8);
  }
  for (let k = 0; k < 20; k++) {
    advanceVolume(sample.positions, r, 0.05);
    for (let i = 0; i < sample.pointCount; i++) {
      const [x, y, z] = sample.positions.subarray(3 * i, 3 * i + 3);
      assert.ok(V(x, y, z, r) <= sample.ellipsoid.R * (1 + 1e-10));
    }
  }
}

// Step-halving approaches a finer reference with the fourth-order accuracy
// expected of RK4 on genuinely coupled, non-equilibrium Lorenz trajectories.
const initial = new Float64Array([21, -9, 52, -17, 28, 64, 4, 7, 12]);
const reference = initial.slice();
advanceVolume(reference, 28, 0.8, 0.000125);
const errors = [0.004, 0.002, 0.001].map(step => {
  const state = initial.slice();
  assert.equal(advanceVolume(state, 28, 0.8, step), state);
  return maximumError(state, reference);
});
assert.ok(errors[1] < errors[0] / 8, `First step-halving errors: ${errors}`);
assert.ok(errors[2] < errors[1] / 8, `Second step-halving errors: ${errors}`);
assert.ok(errors[2] < 1e-5, `Default integration error: ${errors[2]}`);
const unchanged = initial.slice();
advanceVolume(unchanged, 28, 0);
assert.deepEqual(unchanged, initial);

const options = { duration: 0.023, frameStep: 0.005, latitudes: 8, longitudes: 16, interiorCount: 20 };
const cache = await buildVolumeFrames(28, options);
assert.deepEqual(Array.from(cache.times), [0, 0.005, 0.01, 0.015, 0.02, 0.023]);
assert.equal(cache.frames.length, cache.times.length);
assert.deepEqual(cache.positions, seedVolume(28, options).positions);
assert.deepEqual(cache.frames[0], Float32Array.from(cache.positions));
const frozenFirst = cache.frames[0].slice();
assert.ok(cache.frames.every(frame => frame instanceof Float32Array));
assert.ok(cache.frames.every((frame, i) => i === 0 || frame !== cache.frames[i - 1]));
cache.frames[1][0] += 1;
assert.deepEqual(cache.frames[0], frozenFirst);
const direct = cache.positions.slice();
for (let i = 1; i < cache.times.length; i++) advanceVolume(direct, 28, cache.times[i] - cache.times[i - 1]);
assert.deepEqual(cache.frames.at(-1), Float32Array.from(direct));
const zero = await buildVolumeFrames(28, { ...options, duration: 0 });
assert.deepEqual(Array.from(zero.times), [0]);
assert.equal(zero.frames.length, 1);

const decimalTimes = await buildVolumeFrames(28, { ...options, duration: 0.07, frameStep: 0.01 });
assert.equal(decimalTimes.times.length, 8);
assert.equal(decimalTimes.times.at(-1), 0.07);
assert.ok(decimalTimes.times.every((time, i) => i === 0 || time > decimalTimes.times[i - 1]));
await assert.rejects(buildVolumeFrames(1e50, { ...options, duration: 0 }), RangeError);

const aborted = new AbortController();
aborted.abort();
await assert.rejects(buildVolumeFrames(28, { signal: aborted.signal }), { name: "AbortError" });
const active = new AbortController();
setTimeout(() => active.abort(), 0);
await assert.rejects(buildVolumeFrames(28, { signal: active.signal }), { name: "AbortError" });

for (const r of [0, -1, NaN, Infinity, "28"]) assert.throws(() => trappingEllipsoid(r), RangeError);
for (const t of [-1, NaN, Infinity, "1"]) assert.throws(() => volumeFraction(t), RangeError);
for (const options of [{ latitudes: 2 }, { longitudes: 2 }, { interiorCount: -1 }, { latitudes: 3.5 }, { longitudes: Infinity }, { interiorCount: 1_000_000 }]) {
  assert.throws(() => seedVolume(28, options), RangeError);
}
assert.throws(() => advanceVolume([1, 2, 3], 28, 0.1), TypeError);
assert.throws(() => advanceVolume(new Float64Array([1, 2]), 28, 0.1), TypeError);
assert.throws(() => advanceVolume(new Float64Array([1, NaN, 3]), 28, 0.1), RangeError);
assert.throws(() => advanceVolume(initial.slice(), 0, 0.1), RangeError);
assert.throws(() => advanceVolume(initial.slice(), 28, -1), RangeError);
assert.throws(() => advanceVolume(initial.slice(), 28, 0.1, 0), RangeError);
for (const options of [{ duration: -1 }, { frameStep: 0 }, { maxStep: NaN }, { duration: 10000 }]) {
  await assert.rejects(buildVolumeFrames(28, options), RangeError);
}
await assert.rejects(buildVolumeFrames(28, { signal: {} }), TypeError);
console.log("volume-model: geometry, trapping, RK4 convergence, immutable frames, cancellation, and input checks passed");
