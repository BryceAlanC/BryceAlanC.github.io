// A depth-tested, smooth material surface. The boundary positions come from
// the numerical flow; this module changes only how that boundary is lit.
export function createGlossySurface(canvas) {
  const gl = canvas.getContext("webgl", {
    alpha: true, antialias: true, premultipliedAlpha: true,
    preserveDrawingBuffer: false, depth: true
  });
  if (!gl) return createSoftwareGlossySurface(canvas);

  const vertexSource = `
    attribute vec3 aPosition;
    attribute vec3 aNormal;
    attribute float aColor;
    uniform vec3 uCenter;
    uniform vec3 uRight;
    uniform vec3 uUp;
    uniform vec3 uView;
    uniform vec3 uScale;
    varying vec3 vNormal;
    varying float vColor;
    void main() {
      vec3 p = aPosition - uCenter;
      gl_Position = vec4(dot(p, uRight) * uScale.x,
                         dot(p, uUp) * uScale.y,
                        -dot(p, uView) * uScale.z, 1.0);
      vNormal = vec3(dot(aNormal, uRight), dot(aNormal, uUp),
                     dot(aNormal, uView));
      vColor = aColor;
    }
  `;
  const fragmentSource = `
    precision highp float;
    varying vec3 vNormal;
    varying float vColor;
    uniform float uOpacity;
    void main() {
      vec3 n = normalize(vNormal);
      // Both sides receive lighting. Near-degenerate material folds may expose
      // either side of the sampled sheet; they must not turn black arbitrarily.
      if (n.z < 0.0) n = -n;
      vec3 eye = vec3(0.0, 0.0, 1.0);
      vec3 key = normalize(vec3(-0.52, 0.72, 0.82));
      vec3 fill = normalize(vec3(0.75, -0.16, 0.48));
      vec3 rim = normalize(vec3(0.48, 0.64, -0.48));
      vec3 base = mix(vec3(0.12, 0.68, 0.64),
                      vec3(0.96, 0.53, 0.24), clamp(vColor, 0.0, 1.0));
      float diffuse = 0.27 + 0.60 * max(dot(n, key), 0.0)
                           + 0.19 * max(dot(n, fill), 0.0);
      float shine = pow(max(dot(n, normalize(key + eye)), 0.0), 90.0);
      float softShine = pow(max(dot(n, normalize(key + eye)), 0.0), 18.0);
      float fillShine = pow(max(dot(n, normalize(fill + eye)), 0.0), 110.0);
      float fresnel = pow(1.0 - max(n.z, 0.0), 3.0);
      float edge = max(dot(n, rim), 0.0) * fresnel;
      vec3 color = base * diffuse
        + vec3(1.0, 0.98, 0.88) * (0.83 * shine + 0.16 * softShine)
        + vec3(0.67, 0.89, 1.0) * (0.31 * fillShine + 0.24 * edge)
        + vec3(0.08, 0.13, 0.12) * fresnel;
      color = clamp(color, 0.0, 1.0);
      // Premultiplication lets the browser composite this layer over the
      // reference ellipsoid without a dark halo at antialiased edges.
      gl_FragColor = vec4(color * uOpacity, uOpacity);
    }
  `;

  let program, buffers, attributes, uniforms, uintExtension;
  let currentData = null, currentPositions = null, normals = null;
  let indexCount = 0, indexType, disposed = false, lastDraw = null;

  function shader(type, source) {
    const result = gl.createShader(type);
    gl.shaderSource(result, source);
    gl.compileShader(result);
    if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) {
      const detail = gl.getShaderInfoLog(result);
      gl.deleteShader(result);
      throw new Error(`The glossy surface shader could not compile: ${detail}`);
    }
    return result;
  }

  function initialize() {
    const vertex = shader(gl.VERTEX_SHADER, vertexSource);
    const fragment = shader(gl.FRAGMENT_SHADER, fragmentSource);
    program = gl.createProgram();
    gl.attachShader(program, vertex); gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex); gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const detail = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(`The glossy surface shader could not link: ${detail}`);
    }
    buffers = {
      position: gl.createBuffer(), normal: gl.createBuffer(),
      color: gl.createBuffer(), index: gl.createBuffer()
    };
    attributes = Object.fromEntries(["aPosition", "aNormal", "aColor"]
      .map(name => [name, gl.getAttribLocation(program, name)]));
    uniforms = Object.fromEntries(["uCenter", "uRight", "uUp", "uView", "uScale", "uOpacity"]
      .map(name => [name, gl.getUniformLocation(program, name)]));
    uintExtension = gl.getExtension("OES_element_index_uint");
    currentData = null; currentPositions = null;
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
  }

  try { initialize(); } catch (error) {
    console.warn(error.message);
    return createSoftwareGlossySurface(canvas);
  }

  function bindAttribute(buffer, name, size) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(attributes[name]);
    gl.vertexAttribPointer(attributes[name], size, gl.FLOAT, false, 0, 0);
  }

  function prepare(data, positions) {
    if (data !== currentData) {
      if (data.surfaceCount > 65536 && !uintExtension) {
        throw new RangeError("This browser cannot draw a surface with more than 65536 vertices.");
      }
      const indices = data.surfaceCount <= 65536
        ? new Uint16Array(data.triangles) : data.triangles;
      indexType = data.surfaceCount <= 65536 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
      indexCount = indices.length;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers.color);
      gl.bufferData(gl.ARRAY_BUFFER, data.colors.subarray(0, data.surfaceCount), gl.STATIC_DRAW);
      normals = new Float32Array(data.surfaceCount * 3);
      currentData = data; currentPositions = null;
    }
    if (positions !== currentPositions) {
      normals.fill(0);
      const triangles = data.triangles;
      // Area-weighted vertex normals preserve a smooth appearance without
      // moving, inflating, or smoothing any of the material coordinates.
      for (let i = 0; i < triangles.length; i += 3) {
        const a = triangles[i] * 3, b = triangles[i + 1] * 3, c = triangles[i + 2] * 3;
        const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
        const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
        normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
        normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
      }
      for (let i = 0; i < normals.length; i += 3) {
        const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
        if (length > 0) {
          normals[i] /= length; normals[i + 1] /= length; normals[i + 2] /= length;
        } else {
          // Degenerate triangles have zero rasterized area. This finite
          // fallback prevents an unused vertex from introducing NaNs.
          normals[i + 2] = 1;
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers.position);
      const surfacePositions = positions.subarray(0, data.surfaceCount * 3);
      gl.bufferData(gl.ARRAY_BUFFER, surfacePositions instanceof Float32Array
        ? surfacePositions : Float32Array.from(surfacePositions), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers.normal);
      gl.bufferData(gl.ARRAY_BUFFER, normals, gl.DYNAMIC_DRAW);
      currentPositions = positions;
    }
  }

  function draw(options) {
    if (disposed) return false;
    lastDraw = options;
    if (gl.isContextLost()) return false;
    const { data, positions, width, height, camera, opacity = 0.97 } = options;
    if (!(width > 0 && height > 0)) return false;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    gl.viewport(0, 0, w, h);
    gl.depthMask(true); gl.colorMask(true, true, true, true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);
    prepare(data, positions);
    bindAttribute(buffers.position, "aPosition", 3);
    bindAttribute(buffers.normal, "aNormal", 3);
    bindAttribute(buffers.color, "aColor", 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.index);
    const a = Math.cos(camera.azimuth), b = Math.sin(camera.azimuth);
    const c = Math.cos(camera.elevation), s = Math.sin(camera.elevation);
    const [rx, ry, rz] = data.ellipsoid.axes;
    const ex = Math.hypot(a * rx, b * ry);
    const ey = Math.hypot(s * b * rx, s * a * ry, c * rz);
    const scale = camera.zoom * Math.min((width - 64) / (2 * ex), (height - 64) / (2 * ey));
    gl.uniform3fv(uniforms.uCenter, data.ellipsoid.center);
    gl.uniform3f(uniforms.uRight, a, -b, 0);
    gl.uniform3f(uniforms.uUp, -s * b, -s * a, c);
    gl.uniform3f(uniforms.uView, c * b, c * a, s);
    gl.uniform3f(uniforms.uScale, 2 * scale / width, 2 * scale / height, 1 / (2 * Math.max(rx, ry, rz)));
    gl.uniform1f(uniforms.uOpacity, Math.max(0, Math.min(1, opacity)));
    // The depth pass selects the nearest part of the surface before applying
    // transparency, so distant folds cannot shine through as false highlights.
    gl.disable(gl.BLEND);
    gl.depthFunc(gl.LESS); gl.colorMask(false, false, false, false);
    gl.drawElements(gl.TRIANGLES, indexCount, indexType, 0);
    gl.colorMask(true, true, true, true); gl.depthMask(false); gl.depthFunc(gl.EQUAL);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawElements(gl.TRIANGLES, indexCount, indexType, 0);
    gl.depthMask(true); gl.depthFunc(gl.LESS); gl.disable(gl.BLEND);
    return true;
  }

  function clear() {
    lastDraw = null;
    if (disposed || gl.isContextLost()) return;
    gl.depthMask(true); gl.colorMask(true, true, true, true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }
  function lost(event) { event.preventDefault(); }
  function restored() {
    if (disposed) return;
    try { initialize(); if (lastDraw) draw(lastDraw); }
    catch (error) { console.warn(error.message); }
  }
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);
  return {
    draw, clear,
    get supportsUint32() { return Boolean(uintExtension); },
    dispose() {
      clear(); disposed = true;
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
      for (const buffer of Object.values(buffers)) gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      currentData = null; currentPositions = null; normals = null;
    }
  };
}

// Software fallback for browsers or remote displays without a GPU context.
// It uses the same vertex positions, smooth normals, camera, and lighting.
// A real depth buffer keeps a rear fold from painting over a nearer fold.
export function createSoftwareGlossySurface(canvas) {
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) return null;
  let currentData = null, currentPositions = null, normals, projected, lit;
  let image = null, depths = null, disposed = false, lastDrawn = null;
  function unit(x, y, z) { const n = Math.hypot(x, y, z); return [x / n, y / n, z / n]; }
  const key = unit(-0.52, 0.72, 0.82), fill = unit(0.75, -0.16, 0.48), rim = unit(0.48, 0.64, -0.48);
  const halfKey = unit(key[0], key[1], key[2] + 1), halfFill = unit(fill[0], fill[1], fill[2] + 1);
  const clipped = x => Math.max(0, Math.min(1, x));

  function prepare(data, positions) {
    if (currentData !== data) {
      normals = new Float32Array(data.surfaceCount * 3);
      projected = new Float32Array(data.surfaceCount * 3);
      lit = new Float32Array(data.surfaceCount * 3);
      currentData = data; currentPositions = null;
    }
    if (currentPositions === positions) return;
    normals.fill(0);
    for (let i = 0; i < data.triangles.length; i += 3) {
      const a = data.triangles[i] * 3, b = data.triangles[i + 1] * 3, c = data.triangles[i + 2] * 3;
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
      const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
      normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
      normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
    }
    for (let i = 0; i < normals.length; i += 3) {
      const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
      if (length > 0) {
        normals[i] /= length; normals[i + 1] /= length; normals[i + 2] /= length;
      } else normals[i + 2] = 1;
    }
    currentPositions = positions;
  }

  function draw({ data, positions, width, height, camera, opacity = 0.97 }) {
    if (disposed || !(width > 0 && height > 0)) return false;
    if (lastDrawn && lastDrawn.data === data && lastDrawn.positions === positions &&
        lastDrawn.width === width && lastDrawn.height === height &&
        lastDrawn.azimuth === camera.azimuth && lastDrawn.elevation === camera.elevation &&
        lastDrawn.zoom === camera.zoom && lastDrawn.opacity === opacity) return true;
    // Keep a predictable raster budget on high-DPI displays. A dense geometry
    // mesh still controls the silhouette and highlights at this image size.
    const ratio = Math.min(1, 800 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * ratio)), h = Math.max(1, Math.round(height * ratio));
    if (canvas.width !== w || canvas.height !== h || !image) {
      canvas.width = w; canvas.height = h;
      image = context.createImageData(w, h);
      depths = new Float32Array(w * h);
    }
    const pixels = image.data;
    pixels.fill(0); depths.fill(-Infinity);
    prepare(data, positions);
    const a = Math.cos(camera.azimuth), b = Math.sin(camera.azimuth);
    const c = Math.cos(camera.elevation), s = Math.sin(camera.elevation);
    const [rx, ry, rz] = data.ellipsoid.axes;
    const ex = Math.hypot(a * rx, b * ry);
    const ey = Math.hypot(s * b * rx, s * a * ry, c * rz);
    const scale = ratio * camera.zoom * Math.min((width - 64) / (2 * ex), (height - 64) / (2 * ey));
    const [cx, cy, cz] = data.ellipsoid.center;
    for (let i = 0; i < data.surfaceCount; i++) {
      const j = i * 3;
      const x = positions[j] - cx, y = positions[j + 1] - cy, z = positions[j + 2] - cz;
      const forward = b * x + a * y;
      projected[j] = w / 2 + scale * (a * x - b * y);
      projected[j + 1] = h / 2 + scale * (s * forward - c * z);
      projected[j + 2] = c * forward + s * z;
      const wx = normals[j], wy = normals[j + 1], wz = normals[j + 2];
      let nx = a * wx - b * wy, ny = -s * (b * wx + a * wy) + c * wz, nz = c * (b * wx + a * wy) + s * wz;
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const kd = Math.max(0, nx * key[0] + ny * key[1] + nz * key[2]);
      const fd = Math.max(0, nx * fill[0] + ny * fill[1] + nz * fill[2]);
      const kh = Math.max(0, nx * halfKey[0] + ny * halfKey[1] + nz * halfKey[2]);
      const fh = Math.max(0, nx * halfFill[0] + ny * halfFill[1] + nz * halfFill[2]);
      const fresnel = Math.pow(1 - Math.max(0, nz), 3);
      const edge = Math.max(0, nx * rim[0] + ny * rim[1] + nz * rim[2]) * fresnel;
      const diffuse = 0.27 + 0.60 * kd + 0.19 * fd;
      const shine = 0.83 * Math.pow(kh, 90) + 0.16 * Math.pow(kh, 18);
      const fillShine = 0.31 * Math.pow(fh, 110) + 0.24 * edge;
      const color = clipped(data.colors[i]);
      lit[j] = 255 * clipped((0.12 + 0.84 * color) * diffuse + shine + 0.67 * fillShine + 0.08 * fresnel);
      lit[j + 1] = 255 * clipped((0.68 - 0.15 * color) * diffuse + 0.98 * shine + 0.89 * fillShine + 0.13 * fresnel);
      lit[j + 2] = 255 * clipped((0.64 - 0.40 * color) * diffuse + 0.88 * shine + fillShine + 0.12 * fresnel);
    }
    const alpha = Math.round(255 * clipped(opacity));
    for (let i = 0; i < data.triangles.length; i += 3) {
      const ia = data.triangles[i] * 3, ib = data.triangles[i + 1] * 3, ic = data.triangles[i + 2] * 3;
      const ax = projected[ia], ay = projected[ia + 1], az = projected[ia + 2];
      const bx = projected[ib], by = projected[ib + 1], bz = projected[ib + 2];
      const cx = projected[ic], cy = projected[ic + 1], cz = projected[ic + 2];
      const determinant = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(determinant) < 1e-10) continue;
      const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
      const maxX = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
      const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      const maxY = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
      if (maxX < minX || maxY < minY) continue;
      const inverse = 1 / determinant;
      const dx0 = (by - cy) * inverse, dy0 = (cx - bx) * inverse;
      const dx1 = (cy - ay) * inverse, dy1 = (ax - cx) * inverse;
      let row0 = dx0 * (minX + 0.5 - cx) + dy0 * (minY + 0.5 - cy);
      let row1 = dx1 * (minX + 0.5 - cx) + dy1 * (minY + 0.5 - cy);
      for (let y = minY; y <= maxY; y++, row0 += dy0, row1 += dy1) {
        let t0 = row0, t1 = row1, pixel = y * w + minX;
        for (let x = minX; x <= maxX; x++, pixel++, t0 += dx0, t1 += dx1) {
          const t2 = 1 - t0 - t1;
          if (t0 < -1e-6 || t1 < -1e-6 || t2 < -1e-6) continue;
          const depth = t0 * az + t1 * bz + t2 * cz;
          if (depth <= depths[pixel]) continue;
          depths[pixel] = depth;
          const p = pixel * 4;
          pixels[p] = t0 * lit[ia] + t1 * lit[ib] + t2 * lit[ic];
          pixels[p + 1] = t0 * lit[ia + 1] + t1 * lit[ib + 1] + t2 * lit[ic + 1];
          pixels[p + 2] = t0 * lit[ia + 2] + t1 * lit[ib + 2] + t2 * lit[ic + 2];
          pixels[p + 3] = alpha;
        }
      }
    }
    context.putImageData(image, 0, 0);
    lastDrawn = { data, positions, width, height, azimuth: camera.azimuth,
      elevation: camera.elevation, zoom: camera.zoom, opacity };
    return true;
  }
  function clear() {
    lastDrawn = null;
    if (!disposed) context.clearRect(0, 0, canvas.width, canvas.height);
  }
  return {
    draw, clear, supportsUint32: true, backend: "software",
    dispose() {
      clear(); disposed = true;
      image = null; depths = null; normals = null; projected = null; lit = null;
      currentData = null; currentPositions = null;
    }
  };
}
