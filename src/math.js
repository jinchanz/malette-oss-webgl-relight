export const MAX_COLOR_DIMENSION = 2048;
export const MAX_DEPTH_DIMENSION = 512;
export const VALID_MOTIONS = ['still', 'orbit', 'sweep'];

export const DEFAULT_LIGHT = Object.freeze({
  x: -0.38,
  y: 0.32,
  z: 0.72,
  kelvin: 4800,
  intensity: 1.15,
  rim: 0.42,
  ambient: 0.28,
  specular: 0.42,
  normalScale: 2.4,
});

export function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return num < min ? min : num > max ? max : num;
}

export function clamp01(value) {
  return clamp(value, 0, 1);
}

export function smoothstep(edge0, edge1, x) {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-8) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / span);
  return t * t * (3 - 2 * t);
}

/**
 * Frame-rate independent exponential smoothing toward target.
 */
export function damp(current, target, lambda, dt) {
  if (dt <= 0) return current;
  const alpha = 1 - Math.exp(-Math.max(0, lambda) * dt);
  return current + (target - current) * alpha;
}

/**
 * Parse aspect strings like "4:5", "16:10", "1.5", or "auto".
 */
export function resolveAspectRatio(aspectAttr, imgWidth = 0, imgHeight = 0) {
  if (aspectAttr && aspectAttr !== 'auto' && aspectAttr !== 'original') {
    if (aspectAttr.includes(':')) {
      const [wStr, hStr] = aspectAttr.split(':');
      const w = Number(wStr);
      const h = Number(hStr);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        return clamp(w / h, 0.25, 4);
      }
    }
    const numeric = Number(aspectAttr);
    if (Number.isFinite(numeric) && numeric > 0) {
      return clamp(numeric, 0.25, 4);
    }
  }
  if (imgWidth > 0 && imgHeight > 0) {
    return clamp(imgWidth / imgHeight, 0.25, 4);
  }
  return 0.8;
}

/**
 * Compute object-fit: cover UV scale & offset so non-matching container aspects never stretch faces.
 */
export function computeCoverUvTransform(imageAspect, viewAspect) {
  const imgA = clamp(imageAspect || 0.8, 0.1, 10);
  const viewA = clamp(viewAspect || 0.8, 0.1, 10);
  if (Math.abs(viewA - imgA) < 1e-4) {
    return { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 };
  }
  if (viewA > imgA) {
    const scaleY = imgA / viewA;
    return { scaleX: 1, scaleY, offsetX: 0, offsetY: (1 - scaleY) * 0.5 };
  }
  const scaleX = viewA / imgA;
  return { scaleX, scaleY: 1, offsetX: (1 - scaleX) * 0.5, offsetY: 0 };
}

/**
 * Clamp width/height proportionally so neither axis exceeds min(maxDimension, hardCap).
 */
export function clampDimensions(
  width,
  height,
  maxDimension = MAX_COLOR_DIMENSION,
  hardCap = MAX_COLOR_DIMENSION,
) {
  const cap = Math.max(1, Math.min(Math.floor(hardCap || MAX_COLOR_DIMENSION), Math.floor(maxDimension || hardCap)));
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const peak = Math.max(w, h);
  if (peak <= cap) {
    return { width: w, height: h, scaled: false };
  }
  const ratio = cap / peak;
  return {
    width: Math.min(cap, Math.max(1, Math.round(w * ratio))),
    height: Math.min(cap, Math.max(1, Math.round(h * ratio))),
    scaled: true,
  };
}

/**
 * Convert correlated color temperature in Kelvin [1800..12000] to peak-normalized RGB [0..1].
 */
export function kelvinToRgb(kelvin = DEFAULT_LIGHT.kelvin) {
  const k = clamp(kelvin, 1800, 12000);
  const t = k / 100;
  let r;
  let g;
  let b;

  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }

  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;
  const peak = Math.max(rn, gn, bn, 1e-4);
  return [rn / peak, gn / peak, bn / peak];
}

/**
 * Compute a studio rim-light color with subtle warm/cool counter-balance against the key Kelvin.
 */
export function computeRimTint(kelvin = DEFAULT_LIGHT.kelvin) {
  const key = kelvinToRgb(kelvin);
  const coolness = clamp01((6000 - clamp(kelvin, 1800, 12000)) / 3600);
  const warmth = clamp01((clamp(kelvin, 1800, 12000) - 6200) / 4500);
  const baseR = 0.92 - 0.14 * coolness + 0.08 * warmth;
  const baseG = 0.94 - 0.03 * coolness;
  const baseB = 0.96 + 0.04 * coolness - 0.14 * warmth;
  return [
    clamp01(baseR * 0.65 + key[0] * 0.35),
    clamp01(baseG * 0.65 + key[1] * 0.35),
    clamp01(baseB * 0.65 + key[2] * 0.35),
  ];
}

/**
 * Compute effective 3D light position for still, orbit, or sweep modes.
 */
export function computeLightPosition(
  mode,
  phase,
  baseX = DEFAULT_LIGHT.x,
  baseY = DEFAULT_LIGHT.y,
  baseZ = DEFAULT_LIGHT.z,
) {
  const x = clamp(baseX, -1.25, 1.25);
  const y = clamp(baseY, -1.25, 1.25);
  const z = clamp(baseZ, 0.15, 1.6);
  if (mode === 'orbit') {
    return {
      x: clamp(x * 0.45 + Math.cos(phase) * 0.62, -1.2, 1.2),
      y: clamp(y * 0.45 + Math.sin(phase) * 0.48, -1.2, 1.2),
      z,
    };
  }
  if (mode === 'sweep') {
    return {
      x: clamp(Math.sin(phase) * 0.78, -1.2, 1.2),
      y: clamp(y + Math.cos(phase * 2) * 0.14, -1.2, 1.2),
      z,
    };
  }
  return { x, y, z };
}

/**
 * Bilinearly downsample a scalar depth array so width and height never exceed MAX_DEPTH_DIMENSION (512).
 */
export function downsampleDepthField(values, width, height, maxDim = MAX_DEPTH_DIMENSION) {
  const srcW = Math.max(1, Math.round(Number(width) || 0));
  const srcH = Math.max(1, Math.round(Number(height) || 0));
  if (!values || typeof values.length !== 'number' || values.length < srcW * srcH) {
    throw new RangeError(`Depth buffer length must be at least ${srcW * srcH}`);
  }
  const target = clampDimensions(srcW, srcH, maxDim, MAX_DEPTH_DIMENSION);
  const dstW = target.width;
  const dstH = target.height;
  const out = new Float32Array(dstW * dstH);

  if (!target.scaled) {
    for (let i = 0; i < out.length; i++) {
      const v = Number(values[i]);
      out[i] = Number.isFinite(v) ? clamp01(v) : 0;
    }
    return { width: dstW, height: dstH, values: out };
  }

  const xRatio = srcW > 1 && dstW > 1 ? (srcW - 1) / (dstW - 1) : 0;
  const yRatio = srcH > 1 && dstH > 1 ? (srcH - 1) / (dstH - 1) : 0;

  for (let y = 0; y < dstH; y++) {
    const sy = y * yRatio;
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const ty = sy - y0;
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = y * dstW;

    for (let x = 0; x < dstW; x++) {
      const sx = x * xRatio;
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const tx = sx - x0;

      const s00 = clamp01(values[row0 + x0]);
      const s10 = clamp01(values[row0 + x1]);
      const s01 = clamp01(values[row1 + x0]);
      const s11 = clamp01(values[row1 + x1]);

      const top = s00 + (s10 - s00) * tx;
      const bot = s01 + (s11 - s01) * tx;
      out[dstRow + x] = top + (bot - top) * ty;
    }
  }
  return { width: dstW, height: dstH, values: out };
}

/**
 * Separable 3-tap binomial smoothing on a scalar depth field to remove 8-bit quantization terracing.
 */
export function smoothDepthField(values, width, height, passes = 3) {
  const count = clamp(Math.round(passes), 0, 8);
  if (count === 0 || width < 2 || height < 2) return values;
  const scratch = new Float32Array(values.length);

  for (let p = 0; p < count; p++) {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const l = x > 0 ? values[row + x - 1] : values[row + x];
        const r = x + 1 < width ? values[row + x + 1] : values[row + x];
        scratch[row + x] = 0.25 * l + 0.5 * values[row + x] + 0.25 * r;
      }
    }
    for (let y = 0; y < height; y++) {
      const yU = y > 0 ? y - 1 : y;
      const yD = y + 1 < height ? y + 1 : y;
      const rowU = yU * width;
      const rowC = y * width;
      const rowD = yD * width;
      for (let x = 0; x < width; x++) {
        values[rowC + x] = 0.25 * scratch[rowU + x] + 0.5 * scratch[rowC + x] + 0.25 * scratch[rowD + x];
      }
    }
  }
  return values;
}

/**
 * Reconstruct an RGBA8 normal+depth map from a scalar depth field using smoothed 3x3 Sobel gradients.
 * RGB encodes unit normal (+X right, +Y up, +Z toward viewer); Alpha encodes smoothed depth [0..255].
 */
export function reconstructNormalsFromDepth(rawValues, width, height, options = {}) {
  const maxDim = clamp(options.maxDimension ?? MAX_DEPTH_DIMENSION, 8, MAX_DEPTH_DIMENSION);
  const resampled = downsampleDepthField(rawValues, width, height, maxDim);
  const w = resampled.width;
  const h = resampled.height;
  const field = smoothDepthField(resampled.values, w, h, options.smoothPasses ?? 3);

  const strength = clamp(options.normalScale ?? DEFAULT_LIGHT.normalScale, 0.2, 8);
  const scaleX = strength * (w * 0.16);
  const scaleY = strength * (h * 0.16);
  const data = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    const yU = y > 0 ? y - 1 : 0;
    const yD = y + 1 < h ? y + 1 : h - 1;
    const rowU = yU * w;
    const rowC = y * w;
    const rowD = yD * w;

    for (let x = 0; x < w; x++) {
      const xL = x > 0 ? x - 1 : 0;
      const xR = x + 1 < w ? x + 1 : w - 1;

      const tl = field[rowU + xL];
      const tc = field[rowU + x];
      const tr = field[rowU + xR];
      const ml = field[rowC + xL];
      const mc = field[rowC + x];
      const mr = field[rowC + xR];
      const bl = field[rowD + xL];
      const bc = field[rowD + x];
      const br = field[rowD + xR];

      const dzdx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * 0.125;
      const dzdrow = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * 0.125;

      let nx = -dzdx * scaleX;
      let ny = dzdrow * scaleY;
      let nz = 1;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const outIdx = (rowC + x) * 4;
      data[outIdx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[outIdx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[outIdx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[outIdx + 3] = Math.round(clamp01(mc) * 255);
    }
  }

  return { width: w, height: h, data, mode: 'depth-gradient' };
}

/**
 * Analytic smooth spherical-cap normal+depth fallback when no external depth map is provided.
 */
export function createSphericalCapNormals(width = 192, height = 240, options = {}) {
  const clamped = clampDimensions(width, height, MAX_DEPTH_DIMENSION, MAX_DEPTH_DIMENSION);
  const w = clamped.width;
  const h = clamped.height;
  const cx = clamp(options.centerX ?? 0.5, 0.1, 0.9);
  const cy = clamp(options.centerY ?? 0.44, 0.1, 0.9);
  const rx = clamp(options.radiusX ?? 0.46, 0.15, 0.95);
  const ry = clamp(options.radiusY ?? 0.48, 0.15, 0.95);
  const curvature = clamp(options.curvature ?? 0.78, 0.2, 0.95);
  const baseZ = Math.sqrt(Math.max(0.01, 1 - curvature * curvature));
  const data = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    const yn = h > 1 ? y / (h - 1) : 0.5;
    const uy = (cy - yn) / ry;
    for (let x = 0; x < w; x++) {
      const xn = w > 1 ? x / (w - 1) : 0.5;
      const ux = (xn - cx) / rx;
      const r = Math.hypot(ux, uy);
      const envelope = 1 - smoothstep(0.68, 1.16, r);
      const rClamped = Math.min(1, r);

      let nx = ux * curvature * envelope;
      let ny = uy * curvature * envelope;
      const xy2 = nx * nx + ny * ny;
      if (xy2 > 0.92) {
        const s = Math.sqrt(0.92 / xy2);
        nx *= s;
        ny *= s;
      }
      const nz = Math.sqrt(Math.max(0.04, 1 - nx * nx - ny * ny));

      const capSphereZ = Math.sqrt(Math.max(0, 1 - rClamped * rClamped * curvature * curvature));
      const capHeight = (capSphereZ - baseZ) / Math.max(1e-4, 1 - baseZ);
      const depth = clamp01(0.14 + 0.82 * envelope * capHeight);

      const outIdx = (y * w + x) * 4;
      data[outIdx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[outIdx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[outIdx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[outIdx + 3] = Math.round(depth * 255);
    }
  }

  return { width: w, height: h, data, mode: 'spherical-cap' };
}
