import { seedVolume, advanceVolume } from "./volume-model.js?v=20261207-1";
import { createAdaptiveSurface } from "./volume-adaptive.js?v=20261207-3";

import { createGlossySurface } from "./volume-surface.js?v=20261207-2";

const TAU = 2 * Math.PI;
const DEFAULT_CAMERA = { azimuth: -0.65, elevation: 0.35, zoom: 1 };
const PALETTE = Array.from({ length: 64 }, (_, i) => {
  const t = i / 63;
  return `rgb(${Math.round(101 + 151 * t)}, ${Math.round(218 - 46 * t)}, ${Math.round(213 - 103 * t)})`;
});
const number = value => Number(value.toPrecision(5)).toLocaleString("en-US", { maximumSignificantDigits: 5 });
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function projectVolume(ellipsoid, width, height, camera) {
  const [cx, cy, cz] = ellipsoid.center;
  const a = Math.cos(camera.azimuth), b = Math.sin(camera.azimuth);
  const c = Math.cos(camera.elevation), s = Math.sin(camera.elevation);
  function oriented(x, y, z) {
    const dx = x - cx, dy = y - cy, dz = z - cz;
    const horizontal = a * dx - b * dy;
    const forward = b * dx + a * dy;
    return [horizontal, s * forward - c * dz, c * forward + s * dz];
  }
  // The projection of an ellipsoid has these exact horizontal/vertical radii.
  const [rx, ry, rz] = ellipsoid.axes;
  const ex = Math.hypot(a * rx, b * ry);
  const ey = Math.hypot(s * b * rx, s * a * ry, c * rz);
  const scale = camera.zoom * Math.min((width - 64) / (2 * ex), (height - 64) / (2 * ey));
  return {
    scale,
    point(x, y, z) {
      const p = oriented(x, y, z);
      return [width / 2 + scale * p[0], height / 2 + scale * p[1], p[2]];
    }
  };
}

function formatVolumeLog(logValue) {
  if (logValue > -4 && logValue < 8) return String(Number((10 ** logValue).toPrecision(4)));
  let exponent = Math.floor(logValue);
  let mantissa = Number((10 ** (logValue - exponent)).toPrecision(4));
  if (mantissa >= 10) { mantissa /= 10; exponent += 1; }
  return `${mantissa}e${exponent}`;
}

export function attachVolumeView(root, { managedVisibility = false } = {}) {
  if (!root.hasAttribute("aria-labelledby")) root.setAttribute("aria-labelledby", "volume-title");
  root.innerHTML = `
    <header class="space-panel-heading volume-heading">
      <div><h2 id="volume-title">A volume carried by the flow</h2>
      <p>The ellipsoid traps the motion. The material inside it moves, folds, and contracts.</p></div>
      <span class="volume-parameter"></span>
    </header>
    <p class="volume-unavailable" hidden></p>
    <div class="volume-content">
      <div class="volume-stage">
        <div class="volume-camera" role="group" aria-label="Volume camera">
          <label>View <select class="volume-projection"><option value="free">3D</option><option value="xz">x-z</option><option value="xy">x-y</option><option value="yz">y-z</option></select></label>
          <button type="button" data-camera="left" aria-label="Rotate volume left">Rotate left</button>
          <button type="button" data-camera="right" aria-label="Rotate volume right">Rotate right</button>
          <button type="button" data-camera="reset">Fit ellipsoid</button>
        </div>
        <div class="volume-canvas-wrap">
          <canvas class="volume-canvas" tabindex="0" role="img" aria-label="The fixed Lorenz trapping ellipsoid and the evolving material initially filling it" aria-describedby="volume-canvas-help volume-display-note" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown + - 0"></canvas>
          <canvas class="volume-surface-canvas" aria-hidden="true"></canvas>
          <p class="volume-loading" role="status">Preparing the material volume...</p>
        </div>
        <div class="volume-legend">
          <span><i class="volume-fixed-swatch"></i>Fixed trapping ellipsoid</span>
          <span><i class="volume-moving-swatch"></i>Moving material</span>
          <span class="volume-color-legend">Initial height: <i></i> low to high</span>
        </div>
        <p id="volume-canvas-help" class="volume-help">Drag to rotate. Arrow keys rotate, + and - zoom, and 0 fits the ellipsoid. Colors stay attached to the same material points.</p>
        <p class="volume-quality-note" hidden></p>
      </div>
      <aside class="volume-story" aria-label="Volume and time controls">
        <div class="volume-metric"><span>Volume remaining</span><output class="volume-fraction" aria-live="off">100%</output><small>of the volume at time zero</small></div>
        <div class="volume-formula">Vol(E<sub>t</sub>) / Vol(E) = e<sup>-41t/3</sup></div>
        <div class="volume-log" aria-hidden="true"><div class="volume-log-track"><span></span></div><div class="volume-log-labels"><span>100%</span><span>1%</span><span>0.01%</span><span>0.0001%</span></div></div>
        <p class="volume-log-caption">Logarithmic scale. Each interval is another 100-fold decrease.</p>
        <dl class="volume-numbers"><div><dt>Initial volume</dt><dd class="volume-initial"></dd></div><div><dt>Current volume</dt><dd class="volume-current"></dd></div></dl>
        <fieldset class="volume-playback" disabled>
          <legend class="volume-sr-only">Material volume playback</legend>
          <div class="volume-time-label"><label for="volume-time">Flow time <output id="volume-time-readout">0.000</output></label><span>slow motion</span></div>
          <input id="volume-time" type="range" min="0" max="2" step="0.01" value="0" aria-label="Material volume flow time" />
          <div class="volume-buttons"><button type="button" class="volume-play" aria-pressed="false">Play deformation</button><button type="button" class="volume-reset">Reset</button></div>
          <div class="volume-checkpoints" role="group" aria-label="Jump to a flow time">${[0, 0.1, 0.25, 0.5, 1, 2].map(t => `<button type="button" data-time="${t}">t = ${t}</button>`).join("")}</div>
          <p class="volume-clock-note">This clock follows the whole volume, independently of the trajectory above. One flow-time unit plays over 20 seconds.</p>
        </fieldset>
        <fieldset class="volume-layers"><legend>Show</legend>
          <label><input type="checkbox" data-layer="fixed" checked /> Fixed ellipsoid</label>
          <label><input type="checkbox" data-layer="grid" /> Surface grid</label>
          <label><input type="checkbox" data-layer="interior" /> Interior points</label>
          <label><input type="checkbox" data-layer="shaded" checked /> Glossy surface</label>
        </fieldset>
        <div class="volume-opacity-control"><label for="volume-opacity">Surface opacity <output>97%</output></label><input id="volume-opacity" type="range" min="90" max="100" step="1" value="97" /><button class="volume-surface-end" type="button">Extend time range</button></div>
      </aside>
    </div>
    <div class="volume-explanation">
      <p><strong>Fixed container, moving contents.</strong> The solid ellipsoid E is forward invariant: a point that starts inside cannot escape. Its moving image E<sub>t</sub> = &Phi;<sub>t</sub>(E) occupies less and less of that same container. The boundary moves too.</p>
      <p><strong>Thin does not mean small in every direction.</strong> The material stretches and folds while its three-dimensional volume decreases. At every finite time its volume is still positive; zero volume is a limiting statement.</p>
      <details><summary>The ellipsoid from the lecture notes</summary><p>For the parameters here, &sigma; = 10 and b = 8/3. We use the solid region</p><p class="volume-equation">E = { (x,y,z) : rx<sup>2</sup> + 10y<sup>2</sup> + 10(z - 2r)<sup>2</sup> &le; 56r<sup>2</sup> }.</p><p>The level 56r<sup>2</sup> is 1.05 times the bound K in the notes. For r &gt; 0 it is a compact, forward-invariant, absorbing ellipsoid. Its center is (0,0,2r). Points started outside eventually enter; this animation follows material initially inside.</p></details>
      <p id="volume-display-note" class="volume-display-note">The volume readout is the exact exponential law. The glossy surface follows material points, with more detail added as it folds. Very fine folds may remain unresolved: any small gaps in the display are sampling artifacts, while the true moving boundary stays continuous.</p>
    </div>`;
  const $ = selector => root.querySelector(selector);
  const canvas = $(".volume-canvas");
  const context = canvas.getContext("2d");
  const surfaceCanvas = $(".volume-surface-canvas");
  const glossy = createGlossySurface(surfaceCanvas);
  const controls = {
    content: $(".volume-content"), unavailable: $(".volume-unavailable"), explanation: $(".volume-explanation"),
    clockNote: $(".volume-clock-note"), surfaceNote: $(".volume-quality-note"), opacity: $("#volume-opacity"), opacityValue: $(".volume-opacity-control output"), surfaceEnd: $(".volume-surface-end"),
    loading: $(".volume-loading"), fieldset: $(".volume-playback"), slider: $("#volume-time"),
    play: $(".volume-play"), reset: $(".volume-reset"), time: $("#volume-time-readout"),
    fraction: $(".volume-fraction"), initial: $(".volume-initial"), current: $(".volume-current"),
    projection: $(".volume-projection"), logMarker: $(".volume-log-track span"), parameter: $(".volume-parameter")
  };
  const layers = { fixed: true, grid: false, interior: false, shaded: true };
  let surfaceFrame = null, surfaceEngine = null, surfaceFailed = false, opacity = 0.97;
  let pointState = null, pointTime = 0, timeRange = 2;
  let seekQueue = Promise.resolve(), seekRevision = 0, activeSeekController = null, activeSeekQuiet = false, playbackEpoch = 0;
  const camera = { ...DEFAULT_CAMERA };
  let data = null, requested = null, generation = 0, prepareTimer = null;
  let playing = false, animation = null, time = 0, playbackTime = 0, lastFrame = null, drag = null, repaint = null;
  let active = !managedVisibility;
  let visible = typeof IntersectionObserver !== "function";
  let projectionPoints = null;
  root.dataset.status = "idle";

  function pause() {
    playing = false;
    playbackEpoch += 1;
    if (activeSeekQuiet) { activeSeekController?.abort(); seekRevision += 1; }
    if (data && root.dataset.status !== "loading") controls.loading.hidden = true;
    if (animation !== null) cancelAnimationFrame(animation);
    animation = null;
    lastFrame = null;
    controls.play.textContent = "Play deformation";
    controls.play.setAttribute("aria-pressed", "false");
  }

  function updateReadout() {
    controls.clockNote.textContent = "Playback continues until paused. One flow-time unit takes about 20 seconds; the time range expands automatically.";
    const loss = (41 / 3) * time / Math.LN10;
    const logSpan = Math.max(6, Math.ceil(loss / 6) * 6);
    while (time >= 0.95 * timeRange) timeRange *= 2;
    controls.time.textContent = time.toFixed(4);
    controls.slider.max = String(timeRange);
    controls.slider.value = String(time);
    controls.fraction.textContent = `${formatVolumeLog(2 - loss)}%`;
    controls.logMarker.style.left = `${clamp(loss / logSpan * 100, 0, 100)}%`;
    root.querySelectorAll(".volume-log-labels span").forEach((label, index) => {
      label.textContent = `${formatVolumeLog(2 - index * logSpan / 3)}%`;
    });
    $(".volume-log-caption").textContent = `Logarithmic scale. Each interval is another factor of ${logSpan / 3 < 8 ? number(10 ** (logSpan / 3)) : `10^${logSpan / 3}`} smaller.`;
    if (data) {
      controls.initial.textContent = `${number(data.ellipsoid.initialVolume)} units\u00b3`;
      controls.current.textContent = `${formatVolumeLog(Math.log10(data.ellipsoid.initialVolume) - loss)} units\u00b3`;
    }
    root.querySelectorAll("[data-time]").forEach(button => {
      button.setAttribute("aria-pressed", String(Math.abs(Number(button.dataset.time) - time) < 0.001));
    });
  }

  function draw() {
    if (!data || !context) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(width * ratio), h = Math.round(height * ratio);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const background = context.createLinearGradient(0, 0, width, height);
    background.addColorStop(0, "#0c3028"); background.addColorStop(1, "#061b17");
    context.fillStyle = background; context.fillRect(0, 0, width, height);
    context.lineCap = "round"; context.lineJoin = "round";
    const projection = projectVolume(data.ellipsoid, width, height, camera);
    const positions = pointState;
    if (!projectionPoints || projectionPoints.length !== data.pointCount * 3) projectionPoints = new Float64Array(data.pointCount * 3);
    for (let i = 0; i < data.pointCount; i += 1) {
      projectionPoints.set(projection.point(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]), i * 3);
    }
    const colorAt = index => PALETTE[clamp(Math.round(data.colors[index] * 63), 0, 63)];

    // Fixed reference curves are always drawn from the initial coordinates.
    if (layers.fixed) {
      context.strokeStyle = "#c0dfcd52"; context.lineWidth = 1;
      context.setLineDash([4, 4]);
      for (const curve of data.lines) {
        context.beginPath();
        for (let j = 0; j < curve.length; j += 1) {
          const i = curve[j] * 3;
          const [x, y] = projection.point(data.positions[i], data.positions[i + 1], data.positions[i + 2]);
          if (j === 0) context.moveTo(x, y); else context.lineTo(x, y);
        }
        context.stroke();
      }
      context.setLineDash([]);
    }

    const maximumChord = 0.095 * Math.max(...data.ellipsoid.axes);
    function resolved(a, b) {
      const ia = a * 3, ib = b * 3;
      const length = Math.hypot(positions[ia] - positions[ib], positions[ia + 1] - positions[ib + 1], positions[ia + 2] - positions[ib + 2]);
      const original = Math.hypot(data.positions[ia] - data.positions[ib], data.positions[ia + 1] - data.positions[ib + 1], data.positions[ia + 2] - data.positions[ib + 2]);
      return length <= maximumChord && length <= 3 * original;
    }
    let showSurface = layers.shaded && glossy && surfaceFrame && surfaceFrame.data.triangles.length > 0 && Math.abs(surfaceFrame.time - time) < 1e-8;
    surfaceCanvas.hidden = !showSurface;
    if (showSurface) {
      showSurface = glossy.draw({ data: surfaceFrame.data, positions: surfaceFrame.positions, width, height, camera, opacity });
      surfaceCanvas.hidden = !showSurface;
    } else {
      glossy?.clear();
    }
    const unresolved = surfaceFrame?.quality?.omittedTriangles > 0;
    controls.surfaceNote.hidden = !layers.shaded || (!!showSurface && !unresolved);
    controls.surfaceNote.textContent = showSurface
      ? "Some of the finest folds are only partly resolved. Small gaps are display artifacts; the true surface remains continuous."
      : surfaceFailed
        ? "The surface could not be updated. Material points remain visible; reset to try the surface again."
        : !glossy
          ? "The glossy surface is unavailable in this browser. Showing material points instead."
          : "The finest surface folds are unresolved at this scale. Material points remain visible.";
    root.dataset.surfaceTriangles = String(surfaceFrame?.quality?.renderedTriangles ?? 0);
    root.dataset.unresolvedTriangles = String(surfaceFrame?.quality?.omittedTriangles ?? 0);
    if (layers.grid) {
      context.lineWidth = 0.9;
      context.globalAlpha = 0.62;
      for (const curve of data.lines) {
        for (let j = 1; j < curve.length; j += 1) {
          const a = curve[j - 1], b = curve[j];
          if (!resolved(a, b)) continue;
          context.strokeStyle = colorAt(a);
          context.beginPath(); context.moveTo(projectionPoints[a * 3], projectionPoints[a * 3 + 1]);
          context.lineTo(projectionPoints[b * 3], projectionPoints[b * 3 + 1]); context.stroke();
        }
      }
      context.globalAlpha = 1;
    }
    // A point shell continues to show the sampled boundary without connecting
    // increasingly separated samples across unresolved folds.
    const order = Array.from({ length: showSurface ? (layers.interior ? data.pointCount - data.surfaceCount : 0) : (layers.interior ? data.pointCount : data.surfaceCount) }, (_, i) => showSurface ? i + data.surfaceCount : i);
    order.sort((a, b) => projectionPoints[a * 3 + 2] - projectionPoints[b * 3 + 2]);
    for (const i of order) {
      const boundary = i < data.surfaceCount;
      context.globalAlpha = boundary ? 0.47 : 0.88;
      context.fillStyle = colorAt(i);
      context.beginPath(); context.arc(projectionPoints[i * 3], projectionPoints[i * 3 + 1], boundary ? 0.82 : 1.65, 0, TAU); context.fill();
    }
    context.globalAlpha = 1;
    // A small orientation triad stays readable even when the material is thin.
    const anchor = [width - 54, height - 50];
    const center = data.ellipsoid.center;
    const [ox, oy] = projection.point(...center);
    context.font = "600 12px system-ui, sans-serif";
    context.textAlign = "center"; context.textBaseline = "middle";
    for (let axis = 0; axis < 3; axis += 1) {
      const p = center.slice(); p[axis] += 1;
      const [x, y] = projection.point(...p);
      const length = Math.hypot(x - ox, y - oy);
      if (length < 0.01) continue;
      const dx = 25 * (x - ox) / length, dy = 25 * (y - oy) / length;
      context.strokeStyle = "#9fbbb1"; context.fillStyle = "#c8ddd5"; context.lineWidth = 1.1;
      context.beginPath(); context.moveTo(...anchor); context.lineTo(anchor[0] + dx, anchor[1] + dy); context.stroke();
      context.fillText("xyz"[axis], anchor[0] + dx * 1.35, anchor[1] + dy * 1.35);
    }
    root.dataset.time = time.toFixed(3);
  }

  function requestDraw() {
    if (repaint !== null) return;
    repaint = requestAnimationFrame(() => { repaint = null; draw(); });
  }
  function seek(value, { quiet = false } = {}) {
    if (!data || !Number.isFinite(value)) return Promise.resolve(false);
    const target = Math.max(0, value);
    const revision = ++seekRevision, ownGeneration = generation;
    const engine = surfaceEngine, seed = data, r = requested.r;
    activeSeekController?.abort();
    const aborter = new AbortController();
    activeSeekController = aborter; activeSeekQuiet = quiet;
    if (!quiet) {
      controls.loading.hidden = false;
      controls.loading.textContent = target === 0 ? "Preparing the material volume..." : `Following the material to t = ${target.toFixed(3)}...`;
    }
    const task = seekQueue.catch(() => {}).then(async () => {
      if (revision !== seekRevision || ownGeneration !== generation || aborter.signal.aborted) return false;
      let nextSurface = null;
      if (engine && layers.shaded && !surfaceFailed) {
        try { nextSurface = await engine.seek(target, { signal: aborter.signal }); }
        catch (error) {
          if (aborter.signal.aborted || error.name === "AbortError" || ownGeneration !== generation) return false;
          surfaceFailed = true;
          console.warn("The material surface could not be updated:", error);
        }
      }
      if (revision !== seekRevision || ownGeneration !== generation || aborter.signal.aborted) return false;
      const nextTime = nextSurface?.time ?? target;
      if (nextTime < pointTime) { pointState = seed.positions.slice(); pointTime = 0; }
      if (nextTime > pointTime) advanceVolume(pointState, r, nextTime - pointTime);
      pointTime = nextTime;
      time = nextTime; if (!quiet) playbackTime = time;
      surfaceFrame = nextSurface;
      controls.loading.hidden = true;
      controls.fieldset.disabled = false;
      root.dataset.status = "ready";
      updateReadout(); draw();
      return true;
    }).catch(error => {
      if (revision !== seekRevision || ownGeneration !== generation || aborter.signal.aborted || error.name === "AbortError") return false;
      pause();
      controls.loading.hidden = false;
      controls.loading.textContent = "The material could not be advanced. Reset to try again.";
      root.dataset.status = "error";
      console.warn("The material volume could not be advanced:", error);
      return false;
    });
    seekQueue = task;
    return task;
  }
  async function tick(timestamp) {
    animation = null;
    if (!playing || !data) return;
    const epoch = playbackEpoch;
    if (lastFrame !== null) playbackTime += Math.min(250, timestamp - lastFrame) * 0.00005;
    lastFrame = timestamp;
    const target = Math.floor((playbackTime + 1e-10) / 0.01) * 0.01;
    if (target > time + 1e-10) await seek(target, { quiet: true });
    if (playing && epoch === playbackEpoch) animation = requestAnimationFrame(tick);
  }
  async function prepare() {
    if (!active || root.hidden || !visible || !requested || requested.systemId !== "lorenz" || !(requested.r > 0)) return;
    const ownGeneration = generation;
    controls.loading.hidden = false;
    controls.loading.textContent = "Preparing the material volume...";
    root.dataset.status = "loading";
    try {
      data = seedVolume(requested.r);
      pointState = data.positions.slice(); pointTime = 0;
      surfaceEngine = glossy ? createAdaptiveSurface(requested.r) : null;
      surfaceFailed = false;
      await seek(0);
    } catch (error) {
      if (ownGeneration !== generation || error.name === "AbortError") return;
      controls.loading.textContent = "The volume could not be prepared. Change r or reload to try again.";
      root.dataset.status = "error";
    }
  }
  function schedulePrepare() {
    clearTimeout(prepareTimer);
    prepareTimer = setTimeout(() => { prepareTimer = null; prepare(); }, 240);
  }
  function setParameter(systemId, r) {
    if (requested?.systemId === systemId && requested.r === r) return;
    pause();
    activeSeekController?.abort(); activeSeekController = null;
    clearTimeout(prepareTimer); prepareTimer = null;
    generation += 1;
    requested = { systemId, r };
    const retiredEngine = surfaceEngine;
    seekQueue.finally(() => retiredEngine?.dispose?.());
    surfaceEngine = null; surfaceFrame = null; surfaceFailed = false;
    data = null; pointState = null; pointTime = 0;
    glossy?.clear(); surfaceCanvas.hidden = true; projectionPoints = null; time = 0; playbackTime = 0; timeRange = 2;
    controls.fieldset.disabled = true;
    controls.initial.textContent = "-"; controls.current.textContent = "-";
    root.hidden = !active || systemId !== "lorenz";
    const supported = systemId === "lorenz" && Number.isFinite(r) && r > 0;
    controls.content.hidden = !supported;
    controls.explanation.hidden = !supported;
    controls.unavailable.hidden = supported;
    controls.parameter.textContent = systemId === "lorenz" ? `r = ${number(r)}` : "Lorenz volume experiment";
    controls.unavailable.textContent = systemId !== "lorenz"
      ? "Choose the Lorenz system to explore the trapping ellipsoid from the lecture notes."
      : "This ellipsoid requires r > 0. Increase r to use the volume experiment.";
    root.dataset.status = supported ? "idle" : "unavailable";
    updateReadout();
    if (supported) {
      controls.loading.hidden = false;
      controls.loading.textContent = "Preparing the material volume...";
      context?.clearRect(0, 0, canvas.width, canvas.height);
      schedulePrepare();
    }
  }
  controls.opacity.addEventListener("input", () => {
    opacity = Number(controls.opacity.value) / 100;
    controls.opacityValue.textContent = `${Math.round(opacity * 100)}%`;
    requestDraw();
  });
  controls.surfaceEnd.addEventListener("click", () => { timeRange *= 2; updateReadout(); });
  controls.play.addEventListener("click", () => {
    if (!data) return;
    if (playing) { pause(); return; }
    playing = true; lastFrame = null; playbackTime = time; playbackEpoch += 1;
    controls.play.textContent = "Pause deformation";
    controls.play.setAttribute("aria-pressed", "true");
    animation = requestAnimationFrame(tick);
  });
  controls.reset.addEventListener("click", () => {
    pause();
    if (surfaceFailed && glossy && requested?.r > 0) {
      const retiredEngine = surfaceEngine;
      seekQueue.finally(() => retiredEngine?.dispose?.());
      surfaceEngine = createAdaptiveSurface(requested.r);
      surfaceFailed = false;
    }
    seek(0);
  });
  controls.slider.addEventListener("input", () => { pause(); seek(Number(controls.slider.value)); });
  root.querySelectorAll("[data-time]").forEach(button => button.addEventListener("click", () => { pause(); seek(Number(button.dataset.time)); }));
  root.querySelectorAll("[data-layer]").forEach(input => input.addEventListener("change", () => { layers[input.dataset.layer] = input.checked; pause(); updateReadout(); if (input.dataset.layer === "shaded" && input.checked) seek(time); else requestDraw(); }));
  controls.projection.addEventListener("change", () => {
    const orientations = { free: DEFAULT_CAMERA, xz: { azimuth: 0, elevation: 0 }, xy: { azimuth: 0, elevation: -Math.PI / 2 }, yz: { azimuth: -Math.PI / 2, elevation: 0 } };
    Object.assign(camera, orientations[controls.projection.value]); requestDraw();
  });
  root.querySelectorAll("[data-camera]").forEach(button => button.addEventListener("click", () => {
    const action = button.dataset.camera;
    if (action === "reset") Object.assign(camera, DEFAULT_CAMERA);
    else camera.azimuth += action === "left" ? -0.2 : 0.2;
    controls.projection.value = "free"; requestDraw();
  }));
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return;
    camera.azimuth += (event.clientX - drag.x) * 0.007;
    camera.elevation = clamp(camera.elevation + (event.clientY - drag.y) * 0.007, -1.5, 1.5);
    drag.x = event.clientX; drag.y = event.clientY;
    controls.projection.value = "free"; requestDraw();
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(type, () => { drag = null; });
  canvas.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "=", "-", "0"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "ArrowLeft") camera.azimuth -= 0.16;
    if (event.key === "ArrowRight") camera.azimuth += 0.16;
    if (event.key === "ArrowUp") camera.elevation = clamp(camera.elevation - 0.13, -1.5, 1.5);
    if (event.key === "ArrowDown") camera.elevation = clamp(camera.elevation + 0.13, -1.5, 1.5);
    if (["+", "="].includes(event.key)) camera.zoom = clamp(camera.zoom * 1.12, 0.5, 3);
    if (event.key === "-") camera.zoom = clamp(camera.zoom / 1.12, 0.5, 3);
    if (event.key === "0") Object.assign(camera, DEFAULT_CAMERA);
    controls.projection.value = "free"; requestDraw();
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
  const resizeObserver = new ResizeObserver(requestDraw);
  resizeObserver.observe(canvas);
  if (typeof IntersectionObserver === "function") {
    const observer = new IntersectionObserver(entries => {
      visible = entries[0].isIntersecting;
      if (!visible) {
        pause();
        clearTimeout(prepareTimer); prepareTimer = null;
        if (root.dataset.status === "loading") {
          activeSeekController?.abort(); activeSeekController = null;
          generation += 1;
          data = null; pointState = null; surfaceFrame = null;
          root.dataset.status = "idle";
        }
      } else if (!data && root.dataset.status === "idle") schedulePrepare();
      else requestDraw();
    }, { rootMargin: "160px" });
    observer.observe(root);
  }
  function setActive(value) {
    active = Boolean(value);
    root.hidden = !active || requested?.systemId !== "lorenz";
    if (!active) {
      pause();
      clearTimeout(prepareTimer); prepareTimer = null;
    } else if (data) requestDraw();
    else if (root.dataset.status === "idle") schedulePrepare();
  }
  return { setParameter, pause, setActive, redraw: requestDraw };
}
