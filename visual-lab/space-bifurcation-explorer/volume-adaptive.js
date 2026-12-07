import { seedVolume, advanceVolume } from "./volume-model.js?v=20261207-1";

// Refine in material coordinates. A new mesh vertex is a point on the initial
// ellipsoid, integrated from time zero, never a fabricated midpoint in space.
export function createAdaptiveSurface(r, {
  tolerance, maxEdgeLength, maxVertices = 60000, maxStep = 0.002,
  continuationStep = 0.025, maxRefinements = 16,
  latitudes = 12, longitudes = 24
} = {}) {
  const seed = seedVolume(r, { latitudes, longitudes, interiorCount: 0 });
  const ellipsoid = seed.ellipsoid;
  const radius = Math.max(...ellipsoid.axes);
  tolerance ??= radius * 0.005;
  maxEdgeLength ??= radius * 0.15;
  if (!(tolerance > 0 && maxEdgeLength > 0 && maxStep > 0 && continuationStep > 0)) throw new RangeError("Adaptive surface tolerances must be positive.");
  if (!Number.isInteger(maxVertices) || maxVertices < seed.surfaceCount || maxVertices > 1000000) throw new RangeError("Invalid surface vertex budget.");
  if (!Number.isInteger(maxRefinements) || maxRefinements < 1) throw new RangeError("Invalid refinement budget.");
  const stride = 8 * maxVertices;
  let capacity, state, material, count, triangles, probes, activeVertices, time;
  let disposed = false, busy = false, topologyDirty = true, unresolved = new Set();
  function edgeKey(a, b) { return a < b ? a * stride + b : b * stride + a; }
  function initialize() {
    capacity = Math.max(4096, seed.surfaceCount * 8);
    state = new Float64Array(capacity * 3);
    material = new Float64Array(capacity * 3);
    state.set(seed.positions);
    count = seed.surfaceCount;
    for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) material[3 * i + k] = (seed.positions[3 * i + k] - ellipsoid.center[k]) / ellipsoid.axes[k];
    triangles = Array.from(seed.triangles);
    probes = new Map(); activeVertices = seed.surfaceCount; time = 0; topologyDirty = true; unresolved = new Set();
  }
  initialize();
  function check(signal) {
    if (disposed) throw new Error("The adaptive surface has been disposed.");
    if (signal?.aborted) throw signal.reason || new DOMException("Cancelled", "AbortError");
  }
  async function yieldWork(signal) { await new Promise(resolve => setTimeout(resolve, 0)); check(signal); }
  function reserve(required) {
    if (required <= capacity) return;
    const next = Math.max(required, Math.ceil(capacity * 1.6));
    const nextState = new Float64Array(next * 3), nextMaterial = new Float64Array(next * 3);
    nextState.set(state.subarray(0, count * 3)); nextMaterial.set(material.subarray(0, count * 3));
    state = nextState; material = nextMaterial; capacity = next;
  }
  function midpoint(a, b) {
    const key = edgeKey(a, b);
    const known = probes.get(key);
    if (known !== undefined) return known;
    reserve(count + 1);
    const index = count++, offset = index * 3;
    let x = material[a * 3] + material[b * 3];
    let y = material[a * 3 + 1] + material[b * 3 + 1];
    let z = material[a * 3 + 2] + material[b * 3 + 2];
    const length = Math.hypot(x, y, z);
    x /= length; y /= length; z /= length;
    material[offset] = x; material[offset + 1] = y; material[offset + 2] = z;
    state[offset] = ellipsoid.axes[0] * x;
    state[offset + 1] = ellipsoid.axes[1] * y;
    state[offset + 2] = ellipsoid.center[2] + ellipsoid.axes[2] * z;
    probes.set(key, index);
    return index;
  }
  function measure(a, b, midpointIndex) {
    const ia = a * 3, ib = b * 3, im = midpointIndex * 3;
    const error = Math.hypot(state[im] - (state[ia] + state[ib]) / 2,
      state[im + 1] - (state[ia + 1] + state[ib + 1]) / 2,
      state[im + 2] - (state[ia + 2] + state[ib + 2]) / 2);
    const length = Math.hypot(state[ia] - state[ib], state[ia + 1] - state[ib + 1], state[ia + 2] - state[ib + 2]);
    return { error, length, score: Math.max(error / tolerance, length / maxEdgeLength) };
  }
  async function ensureProbes(signal) {
    if (!topologyDirty) return;
    const previous = count, nextProbes = new Map();
    for (let i = 0; i < triangles.length; i += 3) for (let j = 0; j < 3; j++) {
      const a = triangles[i+j], b = triangles[i+(j+1)%3], key = edgeKey(a,b);
      if (!nextProbes.has(key)) nextProbes.set(key,midpoint(a,b));
    }
    probes = nextProbes;
    for (let first = previous; first < count; first += 2048) {
      advanceVolume(state.subarray(first * 3, Math.min(count, first + 2048) * 3), r, time, maxStep);
      if (time > 0.1) await yieldWork(signal);
    }
    topologyDirty = false;
    check(signal);
  }
  function candidates() {
    const result = [];
    let maxError = 0, maxLength = 0;
    for (const [key,middle] of probes) {
      const a = Math.floor(key / stride), b = key - a * stride;
      const measured = measure(a,b,middle);
      maxError = Math.max(maxError, measured.error); maxLength = Math.max(maxLength, measured.length);
      if (measured.score > 1) result.push({ key, middle, score: measured.score });
    }
    return { result, maxError, maxLength };
  }
  function split(marked) {
    const next = [];
    const add = (a, b, c) => next.push(a, b, c);
    for (let i = 0; i < triangles.length; i += 3) {
      const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2];
      const k0 = edgeKey(a, b), k1 = edgeKey(b, c), k2 = edgeKey(c, a);
      const mask = (marked.has(k0) ? 1 : 0) | (marked.has(k1) ? 2 : 0) | (marked.has(k2) ? 4 : 0);
      const m0 = probes.get(k0), m1 = probes.get(k1), m2 = probes.get(k2);
      switch (mask) {
        case 0: add(a,b,c); break;
        case 1: add(a,m0,c); add(m0,b,c); break;
        case 2: add(b,m1,a); add(m1,c,a); break;
        case 4: add(c,m2,b); add(m2,a,b); break;
        case 3: add(b,m1,m0); add(a,m0,c); add(m0,m1,c); break;
        case 5: add(a,m0,m2); add(m0,b,c); add(m0,c,m2); break;
        case 6: add(c,m2,m1); add(a,b,m2); add(b,m1,m2); break;
        case 7: add(a,m0,m2); add(m0,b,m1); add(m2,m1,c); add(m0,m1,m2); break;
      }
    }
    activeVertices += marked.size;
    triangles = next; topologyDirty = true;
  }
  // Remove probes for edges that disappeared during refinement, retaining all
  // actual mesh vertices and all probes of the new triangulation.
  function compact() {
    const remap = new Int32Array(count); remap.fill(-1);
    let used = 0;
    const retain = old => { if (remap[old] < 0) remap[old] = used++; return remap[old]; };
    for (const vertex of triangles) retain(vertex);
    const actualVertices = used;
    const nextProbes = new Map(), nextUnresolved = new Set();
    for (let i = 0; i < triangles.length; i += 3) for (let j = 0; j < 3; j++) {
      const a = triangles[i + j], b = triangles[i + (j + 1) % 3], oldKey = edgeKey(a, b);
      const p = probes.get(oldKey);
      if (p === undefined) continue;
      const nextKey = edgeKey(retain(a), retain(b));
      if (!nextProbes.has(nextKey)) nextProbes.set(nextKey, retain(p));
      if (unresolved.has(oldKey)) nextUnresolved.add(nextKey);
    }
    const nextCapacity = Math.max(4096, Math.ceil(used * 1.15));
    const nextState = new Float64Array(nextCapacity * 3), nextMaterial = new Float64Array(nextCapacity * 3);
    for (let old = 0; old < count; old++) if (remap[old] >= 0) {
      const target = remap[old] * 3, origin = old * 3;
      nextState[target] = state[origin]; nextState[target + 1] = state[origin + 1]; nextState[target + 2] = state[origin + 2];
      nextMaterial[target] = material[origin]; nextMaterial[target + 1] = material[origin + 1]; nextMaterial[target + 2] = material[origin + 2];
    }
    triangles = triangles.map(index => remap[index]);
    state = nextState; material = nextMaterial; capacity = nextCapacity; count = used; probes = nextProbes; activeVertices = actualVertices; unresolved = nextUnresolved; topologyDirty = false;
  }
  async function refine(signal) {
    let iterations = 0, measured;
    while (true) {
      await ensureProbes(signal);
      measured = candidates();
      if (!measured.result.length || iterations >= maxRefinements || activeVertices >= maxVertices) break;
      const budget = maxVertices - activeVertices;
      if (measured.result.length > budget) measured.result.sort((a,b) => b.score - a.score);
      const marked = new Set(measured.result.slice(0, budget).map(entry => entry.key));
      if (!marked.size) break;
      split(marked); iterations++;
      await yieldWork(signal);
    }
    unresolved = new Set(measured.result.map(entry => entry.key));
    if (iterations > 0) compact();
    return { refinements: iterations, maxError: measured.maxError, maxEdgeLength: measured.maxLength,
      refinementLimited: measured.result.length > 0, unresolvedEdges: measured.result.length };
  }
  function snapshot(quality) {
    const accepted = [], rejected = [];
    for (let i = 0; i < triangles.length; i += 3) {
      let resolved = true;
      for (let j = 0; j < 3; j++) {
        const a = triangles[i + j], b = triangles[i + (j + 1) % 3];
        if (unresolved.has(edgeKey(a,b))) resolved = false;
      }
      const destination = resolved ? accepted : rejected;
      destination.push(triangles[i],triangles[i + 1],triangles[i + 2]);
    }
    const positions = Float32Array.from(state.subarray(0, activeVertices * 3));
    const colors = new Float32Array(activeVertices);
    for (let i = 0; i < activeVertices; i++) colors[i] = (material[3 * i + 2] + 1) / 2;
    const data = { ellipsoid, surfaceCount: activeVertices, pointCount: activeVertices,
      triangles: Uint32Array.from(accepted), colors };
    return { data, positions, time, quality: { ...quality, tolerance, edgeTolerance: maxEdgeLength,
      vertices: activeVertices, probes: count - activeVertices,
      omittedTriangles: rejected.length / 3, renderedTriangles: accepted.length / 3 } };
  }
  async function seek(target, { signal } = {}) {
    if (!Number.isFinite(target) || target < 0) throw new RangeError("Surface time must be finite and nonnegative.");
    if (busy) throw new Error("Wait for the current surface seek before requesting another.");
    check(signal); busy = true;
    try {
      if (target < time - 1e-12) initialize();
      let quality;
      if (time === 0) quality = await refine(signal);
      while (time < target - 1e-12) {
        const next = Math.min(target, time + continuationStep);
        advanceVolume(state.subarray(0, count * 3), r, next - time, maxStep);
        time = next;
        await yieldWork(signal);
        quality = await refine(signal);
      }
      time = target;
      if (!quality) quality = await refine(signal);
      check(signal);
      return snapshot(quality);
    } catch (error) {
      // Cancellation can occur after a partial batch of new probes. Reset so
      // the next request never reuses mixed-time state.
      if (!disposed) initialize();
      throw error;
    } finally { busy = false; }
  }
  return { seek, reset() { if (busy) throw new Error("Cannot reset a busy surface."); initialize(); },
    dispose() { disposed = true; state = null; material = null; triangles = []; probes.clear(); } };
}
