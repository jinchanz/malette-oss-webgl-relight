import {
  DEFAULT_LIGHT,
  MAX_COLOR_DIMENSION,
  MAX_DEPTH_DIMENSION,
  VALID_MOTIONS,
  clamp,
  clamp01,
  clampDimensions,
  computeCoverUvTransform,
  computeLightPosition,
  computeRimTint,
  createSphericalCapNormals,
  damp,
  downsampleDepthField,
  kelvinToRgb,
  reconstructNormalsFromDepth,
  resolveAspectRatio,
  smoothDepthField,
  smoothstep,
} from './math.js';

export {
  DEFAULT_LIGHT,
  MAX_COLOR_DIMENSION,
  MAX_DEPTH_DIMENSION,
  VALID_MOTIONS,
  clamp,
  clamp01,
  clampDimensions,
  computeCoverUvTransform,
  computeLightPosition,
  computeRimTint,
  createSphericalCapNormals,
  damp,
  downsampleDepthField,
  kelvinToRgb,
  reconstructNormalsFromDepth,
  resolveAspectRatio,
  smoothDepthField,
  smoothstep,
} from './math.js';

const VERT_WEBGL2 = `#version 300 es
in vec2 aPosition;
uniform vec2 uUvScale;
uniform vec2 uUvOffset;
out vec2 vUv;
out vec2 vScreenPos;

void main() {
  vScreenPos = aPosition;
  vec2 rawUv = vec2(aPosition.x * 0.5 + 0.5, 0.5 - aPosition.y * 0.5);
  vUv = rawUv * uUvScale + uUvOffset;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const LIGHTING_CORE_GLSL = `
vec3 evaluateRelight(vec3 baseSrgb, vec4 nd) {
  vec3 albedo = pow(clamp(baseSrgb, 0.0, 1.0), vec3(2.2));
  vec3 n = normalize(nd.xyz * 2.0 - 1.0);
  float depth = nd.a;

  vec2 aspectVec = uViewAspect >= 1.0
    ? vec2(uViewAspect, 1.0)
    : vec2(1.0, 1.0 / max(0.05, uViewAspect));

  vec3 surfacePos = vec3(vScreenPos * aspectVec, (depth - 0.5) * 0.35);
  vec3 lightPos = vec3(uLightPos.xy * aspectVec * 1.15, max(0.15, uLightPos.z));
  vec3 toLight = lightPos - surfacePos;
  float dist = length(toLight);
  vec3 L = toLight / max(1e-4, dist);
  vec3 V = normalize(vec3(-vScreenPos * 0.18, 1.0));

  float nDotL = dot(n, L);
  float wrap = clamp((nDotL + 0.22) / 1.22, 0.0, 1.0);
  wrap = wrap * wrap * (3.0 - 2.0 * wrap);
  float atten = 1.35 / (0.65 + dist * dist * 0.85);
  float subjectMask = mix(0.62, 1.08, depth);

  vec3 H = normalize(L + V);
  float spec = pow(max(dot(n, H), 0.0), 28.0) * 0.26 * (0.35 + 0.65 * depth);

  vec3 keyContrib = albedo * uLightColor * (uIntensity * wrap * atten * subjectMask)
    + uLightColor * (uIntensity * spec * atten * uSpecular);

  float offAxis = clamp(length(uLightPos.xy) * 1.4, 0.0, 1.0);
  vec3 rimDir = normalize(vec3(-uLightPos.xy, 0.26) + vec3(1e-4, 0.0, 0.0));
  float rimSide = mix(1.0, clamp(dot(n, rimDir) * 0.85 + 0.55, 0.0, 1.0), offAxis);
  float fresnel = pow(clamp(1.0 - max(dot(n, V), 0.0), 0.0, 1.0), 1.85);
  float rimMask = fresnel * rimSide * smoothstep(0.14, 0.72, depth);
  vec3 rimContrib = (albedo * 0.55 + vec3(0.45)) * uRimColor * (uRim * rimMask * 1.45);

  vec3 lit = albedo * uAmbient + keyContrib + rimContrib;
  vec3 mapped = lit / (1.0 + max(vec3(0.0), lit - 0.85) * 0.48);
  return pow(clamp(mapped, 0.0, 1.0), vec3(1.0 / 2.2));
}
`;

const FRAG_WEBGL2 = `#version 300 es
precision highp float;
uniform sampler2D uColorTex;
uniform sampler2D uNormalDepthTex;
uniform vec3 uLightPos;
uniform vec3 uLightColor;
uniform vec3 uRimColor;
uniform float uIntensity;
uniform float uRim;
uniform float uAmbient;
uniform float uSpecular;
uniform float uViewAspect;
in vec2 vUv;
in vec2 vScreenPos;
out vec4 fragColor;
${LIGHTING_CORE_GLSL}
void main() {
  vec2 uv = clamp(vUv, vec2(0.001), vec2(0.999));
  fragColor = vec4(evaluateRelight(texture(uColorTex, uv).rgb, texture(uNormalDepthTex, uv)), 1.0);
}
`;

const VERT_WEBGL1 = `
attribute vec2 aPosition;
uniform vec2 uUvScale;
uniform vec2 uUvOffset;
varying vec2 vUv;
varying vec2 vScreenPos;

void main() {
  vScreenPos = aPosition;
  vec2 rawUv = vec2(aPosition.x * 0.5 + 0.5, 0.5 - aPosition.y * 0.5);
  vUv = rawUv * uUvScale + uUvOffset;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const FRAG_WEBGL1 = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D uColorTex;
uniform sampler2D uNormalDepthTex;
uniform vec3 uLightPos;
uniform vec3 uLightColor;
uniform vec3 uRimColor;
uniform float uIntensity;
uniform float uRim;
uniform float uAmbient;
uniform float uSpecular;
uniform float uViewAspect;
varying vec2 vUv;
varying vec2 vScreenPos;
${LIGHTING_CORE_GLSL}
void main() {
  vec2 uv = clamp(vUv, vec2(0.001), vec2(0.999));
  gl_FragColor = vec4(evaluateRelight(texture2D(uColorTex, uv).rgb, texture2D(uNormalDepthTex, uv)), 1.0);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Unable to create WebGL shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'Shader compile error';
    gl.deleteShader(shader);
    throw new Error(info);
  }
  return shader;
}

function linkProgram(gl, vsSource, fsSource) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error('Unable to create WebGL program');
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) || 'Program link error';
    gl.deleteProgram(program);
    throw new Error(info);
  }
  return program;
}

function createLinearTexture(gl) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return tex;
}

export class RelightRenderer {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.preserveDrawingBuffer = Boolean(options.preserveDrawingBuffer);
    this.prefer2d = Boolean(options.prefer2d);
    this.mode = 'none';
    this.webglVersion = 0;
    this.maxTextureSize = MAX_COLOR_DIMENSION;
    this.contextLost = false;
    this.gl = null;
    this.ctx2d = null;
    this.program = null;
    this.quadBuffer = null;
    this.colorTex = null;
    this.normalTex = null;
    this.colorSource = null;
    this.imageWidth = 0;
    this.imageHeight = 0;
    this.uniforms = null;
    this.attribLoc = -1;
    this.init();
  }

  init() {
    this.dispose();
    this.contextLost = false;

    if (!this.prefer2d) {
      const attrs = {
        alpha: false,
        antialias: false,
        depth: false,
        preserveDrawingBuffer: this.preserveDrawingBuffer,
        powerPreference: 'high-performance',
      };
      let gl = null;
      let version = 0;
      try {
        gl = this.canvas.getContext('webgl2', attrs);
        if (gl) {
          version = 2;
        } else {
          gl = this.canvas.getContext('webgl', attrs);
          if (gl) version = 1;
        }
      } catch {
        gl = null;
      }

      if (gl && !gl.isContextLost()) {
        try {
          const vs = version === 2 ? VERT_WEBGL2 : VERT_WEBGL1;
          const fs = version === 2 ? FRAG_WEBGL2 : FRAG_WEBGL1;
          const program = linkProgram(gl, vs, fs);
          const quadBuffer = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
          gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
            gl.STATIC_DRAW,
          );

          const attribLoc = gl.getAttribLocation(program, 'aPosition');
          const uniforms = {
            uColorTex: gl.getUniformLocation(program, 'uColorTex'),
            uNormalDepthTex: gl.getUniformLocation(program, 'uNormalDepthTex'),
            uUvScale: gl.getUniformLocation(program, 'uUvScale'),
            uUvOffset: gl.getUniformLocation(program, 'uUvOffset'),
            uLightPos: gl.getUniformLocation(program, 'uLightPos'),
            uLightColor: gl.getUniformLocation(program, 'uLightColor'),
            uRimColor: gl.getUniformLocation(program, 'uRimColor'),
            uIntensity: gl.getUniformLocation(program, 'uIntensity'),
            uRim: gl.getUniformLocation(program, 'uRim'),
            uAmbient: gl.getUniformLocation(program, 'uAmbient'),
            uSpecular: gl.getUniformLocation(program, 'uSpecular'),
            uViewAspect: gl.getUniformLocation(program, 'uViewAspect'),
          };

          const gpuMax = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || MAX_COLOR_DIMENSION;
          this.gl = gl;
          this.webglVersion = version;
          this.maxTextureSize = Math.min(MAX_COLOR_DIMENSION, Math.max(64, gpuMax));
          this.program = program;
          this.quadBuffer = quadBuffer;
          this.attribLoc = attribLoc;
          this.uniforms = uniforms;
          this.colorTex = createLinearTexture(gl);
          this.normalTex = createLinearTexture(gl);
          this.mode = 'webgl';
          gl.clearColor(0.047, 0.051, 0.063, 1);
          return;
        } catch {
          this.dispose();
        }
      }
    }

    try {
      this.ctx2d = this.canvas.getContext('2d');
    } catch {
      this.ctx2d = null;
    }
    this.mode = this.ctx2d ? '2d' : 'none';
    this.webglVersion = 0;
    this.maxTextureSize = MAX_COLOR_DIMENSION;
  }

  markContextLost() {
    this.contextLost = true;
    this.gl = null;
    this.program = null;
    this.quadBuffer = null;
    this.colorTex = null;
    this.normalTex = null;
    this.uniforms = null;
  }

  uploadColor(source, width, height) {
    this.colorSource = source;
    this.imageWidth = width || source?.width || source?.naturalWidth || 0;
    this.imageHeight = height || source?.height || source?.naturalHeight || 0;
    if (!this.gl || !this.colorTex || !source || this.contextLost) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.colorTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  uploadNormalDepth(normalMap) {
    if (!this.gl || !this.normalTex || !normalMap || this.contextLost) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      normalMap.width,
      normalMap.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      normalMap.data,
    );
  }

  resize(cssWidth, cssHeight, maxDpr = 2) {
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, maxDpr);
    const rawW = Math.max(1, Math.round(cssWidth * dpr));
    const rawH = Math.max(1, Math.round(cssHeight * dpr));
    const clamped = clampDimensions(rawW, rawH, this.maxTextureSize, MAX_COLOR_DIMENSION);
    if (this.canvas.width !== clamped.width || this.canvas.height !== clamped.height) {
      this.canvas.width = clamped.width;
      this.canvas.height = clamped.height;
    }
    return { width: clamped.width, height: clamped.height };
  }

  render(params) {
    if (this.contextLost) return;
    const w = Math.max(1, this.canvas.width);
    const h = Math.max(1, this.canvas.height);
    const viewAspect = w / h;
    const imgAspect = this.imageWidth > 0 && this.imageHeight > 0 ? this.imageWidth / this.imageHeight : viewAspect;
    const uvFit = computeCoverUvTransform(imgAspect, viewAspect);
    const lightRgb = kelvinToRgb(params.kelvin);
    const rimRgb = computeRimTint(params.kelvin);

    if (this.mode === 'webgl' && this.gl && this.program) {
      const gl = this.gl;
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.program);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
      gl.enableVertexAttribArray(this.attribLoc);
      gl.vertexAttribPointer(this.attribLoc, 2, gl.FLOAT, false, 0, 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.colorTex);
      gl.uniform1i(this.uniforms.uColorTex, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
      gl.uniform1i(this.uniforms.uNormalDepthTex, 1);

      gl.uniform2f(this.uniforms.uUvScale, uvFit.scaleX, uvFit.scaleY);
      gl.uniform2f(this.uniforms.uUvOffset, uvFit.offsetX, uvFit.offsetY);
      gl.uniform3f(this.uniforms.uLightPos, params.x, params.y, params.z);
      gl.uniform3f(this.uniforms.uLightColor, lightRgb[0], lightRgb[1], lightRgb[2]);
      gl.uniform3f(this.uniforms.uRimColor, rimRgb[0], rimRgb[1], rimRgb[2]);
      gl.uniform1f(this.uniforms.uIntensity, params.intensity);
      gl.uniform1f(this.uniforms.uRim, params.rim);
      gl.uniform1f(this.uniforms.uAmbient, params.ambient);
      gl.uniform1f(this.uniforms.uSpecular, params.specular);
      gl.uniform1f(this.uniforms.uViewAspect, viewAspect);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
      return;
    }

    if (this.mode === '2d' && this.ctx2d && this.colorSource) {
      const ctx = this.ctx2d;
      ctx.save();
      ctx.fillStyle = '#0c0d10';
      ctx.fillRect(0, 0, w, h);

      const srcW = this.imageWidth || w;
      const srcH = this.imageHeight || h;
      const cover = Math.max(w / srcW, h / srcH);
      const drawW = srcW * cover;
      const drawH = srcH * cover;
      ctx.drawImage(this.colorSource, (w - drawW) * 0.5, (h - drawH) * 0.5, drawW, drawH);

      // Directional darkroom shadow gradient from key-lit side to shadow side
      const lx = (params.x * 0.5 + 0.5) * w;
      const ly = (0.5 - params.y * 0.5) * h;
      const rx = w - lx;
      const ry = h - ly;
      const shadowAlpha = clamp01(1 - clamp(params.ambient, 0, 1) * 0.85) * 0.74;
      const shadowGrad = ctx.createLinearGradient(lx, ly, rx, ry);
      shadowGrad.addColorStop(0, `rgba(6, 8, 12, ${(shadowAlpha * 0.12).toFixed(3)})`);
      shadowGrad.addColorStop(1, `rgba(6, 8, 12, ${shadowAlpha.toFixed(3)})`);
      ctx.fillStyle = shadowGrad;
      ctx.fillRect(0, 0, w, h);

      // Key light radial spot in screen coordinates
      const radius = Math.hypot(w, h) * (0.34 + clamp(params.z, 0.15, 1.6) * 0.28);
      const r255 = Math.round(lightRgb[0] * 255);
      const g255 = Math.round(lightRgb[1] * 255);
      const b255 = Math.round(lightRgb[2] * 255);
      const keyAlpha = clamp01(params.intensity * 0.42);

      ctx.globalCompositeOperation = 'screen';
      const keyGrad = ctx.createRadialGradient(lx, ly, radius * 0.03, lx, ly, radius);
      keyGrad.addColorStop(0, `rgba(${r255}, ${g255}, ${b255}, ${keyAlpha.toFixed(3)})`);
      keyGrad.addColorStop(0.55, `rgba(${r255}, ${g255}, ${b255}, ${(keyAlpha * 0.38).toFixed(3)})`);
      keyGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = keyGrad;
      ctx.fillRect(0, 0, w, h);

      // Opposite-side subtle rim glow
      if (params.rim > 0.01) {
        const rr = Math.round(rimRgb[0] * 255);
        const rg = Math.round(rimRgb[1] * 255);
        const rb = Math.round(rimRgb[2] * 255);
        const rimAlpha = clamp01(params.rim * 0.28);
        const rimGrad = ctx.createRadialGradient(rx, ry, radius * 0.12, rx, ry, radius * 0.85);
        rimGrad.addColorStop(0, `rgba(${rr}, ${rg}, ${rb}, ${rimAlpha.toFixed(3)})`);
        rimGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = rimGrad;
        ctx.fillRect(0, 0, w, h);
      }

      ctx.restore();
    }
  }

  dispose() {
    if (this.gl && !this.contextLost) {
      const gl = this.gl;
      try {
        if (!gl.isContextLost()) {
          if (this.colorTex) gl.deleteTexture(this.colorTex);
          if (this.normalTex) gl.deleteTexture(this.normalTex);
          if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
          if (this.program) gl.deleteProgram(this.program);
        }
      } catch {
        // Ignore teardown errors on already-disposed contexts
      }
    }
    this.gl = null;
    this.ctx2d = null;
    this.program = null;
    this.quadBuffer = null;
    this.colorTex = null;
    this.normalTex = null;
    this.uniforms = null;
    this.webglVersion = 0;
    this.mode = 'none';
  }
}

const STYLES = `
:host {
  display: block;
  position: relative;
  width: 100%;
  aspect-ratio: var(--rp-aspect, 4 / 5);
  overflow: hidden;
  border-radius: var(--rp-radius, 12px);
  background: var(--rp-bg, #0c0d10);
  contain: layout paint;
}
:host([hidden]) {
  display: none !important;
}
.stage {
  position: relative;
  width: 100%;
  height: 100%;
  outline: none;
  touch-action: none;
  cursor: grab;
  -webkit-user-select: none;
  user-select: none;
}
.stage[data-dragging="1"] {
  cursor: grabbing;
}
:host([disabled]) .stage {
  cursor: default;
  touch-action: auto;
}
.stage:focus-visible {
  box-shadow: inset 0 0 0 2px var(--rp-focus-color, rgba(255, 255, 255, 0.88));
}
canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.reticle {
  position: absolute;
  left: var(--rp-gx, 31%);
  top: var(--rp-gy, 34%);
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.92);
  background: var(--rp-light-tint, rgba(255, 218, 175, 0.38));
  box-shadow: 0 0 14px var(--rp-light-tint, rgba(255, 218, 175, 0.65)), inset 0 0 4px rgba(255, 255, 255, 0.8);
  transform: translate(-50%, -50%);
  pointer-events: none;
  opacity: 0;
}
.stage[data-dragging="1"] .reticle,
:host([show-gizmo]) .reticle {
  opacity: 0.92;
}
@media (prefers-reduced-motion: no-preference) {
  .reticle {
    transition: opacity 140ms ease;
  }
}
::slotted(*) {
  position: relative;
  z-index: 1;
}
`;

const TEMPLATE_HTML = `
<div class="stage" part="stage" role="group" tabindex="0">
  <canvas part="canvas"></canvas>
  <div class="reticle" part="reticle" aria-hidden="true"></div>
  <slot></slot>
</div>
`;

let sharedSheet = null;
let sharedTemplate = null;

function getTemplate() {
  if (!sharedTemplate && typeof document !== 'undefined') {
    sharedTemplate = document.createElement('template');
    sharedTemplate.innerHTML = TEMPLATE_HTML;
  }
  return sharedTemplate;
}

function getSharedSheet() {
  if (!sharedSheet && typeof CSSStyleSheet !== 'undefined') {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(STYLES);
      sharedSheet = sheet;
    } catch {
      sharedSheet = null;
    }
  }
  return sharedSheet;
}

async function loadImageSource(src, crossOrigin) {
  if (typeof src !== 'string' || !src) throw new Error('Image source is empty');
  const isLocal = src.startsWith('blob:') || src.startsWith('data:');
  const attempt = async (target, corsMode) => {
    const img = new Image();
    if (corsMode) img.crossOrigin = corsMode;
    img.decoding = 'async';
    img.src = target;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) {
      throw new Error('Decoded image has zero dimensions');
    }
    return img;
  };
  const resolvedCors =
    crossOrigin ||
    (!isLocal && typeof location !== 'undefined' && new URL(src, location.href).origin !== location.origin
      ? 'anonymous'
      : '');
  try {
    return { img: await attempt(src, resolvedCors), revokeUrl: '' };
  } catch (err) {
    if (isLocal || typeof fetch !== 'function') throw err;
    const res = await fetch(src, { mode: 'cors' });
    if (!res.ok) throw err;
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    try {
      return { img: await attempt(blobUrl, ''), revokeUrl: blobUrl };
    } catch (innerErr) {
      URL.revokeObjectURL(blobUrl);
      throw innerErr;
    }
  }
}

function prepareClampedColorSource(img, maxTexSize) {
  const natW = img.naturalWidth || img.width || 1;
  const natH = img.naturalHeight || img.height || 1;
  const dims = clampDimensions(natW, natH, maxTexSize, MAX_COLOR_DIMENSION);
  if (!dims.scaled || typeof document === 'undefined') {
    return {
      source: img,
      width: dims.width,
      height: dims.height,
      naturalWidth: natW,
      naturalHeight: natH,
      clamped: false,
    };
  }
  const c = document.createElement('canvas');
  c.width = dims.width;
  c.height = dims.height;
  const ctx = c.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to allocate 2D downsampling context for oversized texture');
  }
  ctx.drawImage(img, 0, 0, dims.width, dims.height);
  return {
    source: c,
    width: dims.width,
    height: dims.height,
    naturalWidth: natW,
    naturalHeight: natH,
    clamped: true,
  };
}

function extractDepthFieldFromImage(img) {
  const natW = img.naturalWidth || img.width || 1;
  const natH = img.naturalHeight || img.height || 1;
  const dims = clampDimensions(natW, natH, MAX_DEPTH_DIMENSION, MAX_DEPTH_DIMENSION);
  const c = document.createElement('canvas');
  c.width = dims.width;
  c.height = dims.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Unable to read depth image pixels');
  ctx.drawImage(img, 0, 0, dims.width, dims.height);
  const pixels = ctx.getImageData(0, 0, dims.width, dims.height).data;
  const values = new Float32Array(dims.width * dims.height);
  for (let i = 0, p = 0; i < values.length; i++, p += 4) {
    values[i] = (pixels[p] * 0.299 + pixels[p + 1] * 0.587 + pixels[p + 2] * 0.114) / 255;
  }
  c.width = 1;
  c.height = 1;
  return { width: dims.width, height: dims.height, values };
}

const BaseHTMLElement = typeof HTMLElement !== 'undefined' ? HTMLElement : class {};

export class RelightPortraitElement extends BaseHTMLElement {
  static observedAttributes = [
    'src',
    'depth-src',
    'light-x',
    'light-y',
    'light-z',
    'kelvin',
    'intensity',
    'rim',
    'ambient',
    'specular',
    'normal-scale',
    'motion',
    'aspect',
    'hover-track',
    'show-gizmo',
    'renderer-2d',
    'crossorigin',
    'disabled',
    'alt',
    'preserve-drawing-buffer',
  ];

  #stage = null;
  #canvas = null;
  #renderer = null;
  #colorAsset = null;
  #depthField = null;
  #normalMap = null;
  #depthReady = false;
  #loadedAssetKey = '';
  #loadToken = 0;
  #reloadQueued = false;
  #lightOverridden = false;
  #rafId = 0;
  #lastTick = 0;
  #phase = 0;
  #targetX = DEFAULT_LIGHT.x;
  #targetY = DEFAULT_LIGHT.y;
  #targetZ = DEFAULT_LIGHT.z;
  #smoothX = DEFAULT_LIGHT.x;
  #smoothY = DEFAULT_LIGHT.y;
  #smoothZ = DEFAULT_LIGHT.z;
  #needsDraw = true;
  #isVisible = true;
  #prefersReducedMotion = false;
  #resizeObserver = null;
  #intersectionObserver = null;
  #motionMql = null;
  #boundStageListeners = false;
  #boundCanvas = null;

  constructor() {
    super();
    if (typeof this.attachShadow !== 'function') return;
    const root = this.attachShadow({ mode: 'open', delegatesFocus: true });
    const sheet = getSharedSheet();
    if (sheet && 'adoptedStyleSheets' in root) {
      root.adoptedStyleSheets = [sheet];
    } else {
      const style = document.createElement('style');
      style.textContent = STYLES;
      root.append(style);
    }
    const tpl = getTemplate();
    if (tpl) root.append(tpl.content.cloneNode(true));
    this.#stage = root.querySelector('.stage');
    this.#canvas = root.querySelector('canvas');
  }

  get src() { return this.getAttribute('src') ?? ''; }
  set src(val) {
    if (val) this.setAttribute('src', String(val));
    else this.removeAttribute('src');
  }

  get depthSrc() { return this.getAttribute('depth-src') ?? ''; }
  set depthSrc(val) {
    if (val) this.setAttribute('depth-src', String(val));
    else this.removeAttribute('depth-src');
  }

  get lightX() { return this.#targetX; }
  set lightX(val) {
    const next = clamp(val, -1.25, 1.25);
    this.#lightOverridden = false;
    if (this.getAttribute('light-x') === String(next)) {
      this.#setAxisTarget('x', next);
    } else {
      this.setAttribute('light-x', String(next));
    }
  }

  get lightY() { return this.#targetY; }
  set lightY(val) {
    const next = clamp(val, -1.25, 1.25);
    this.#lightOverridden = false;
    if (this.getAttribute('light-y') === String(next)) {
      this.#setAxisTarget('y', next);
    } else {
      this.setAttribute('light-y', String(next));
    }
  }

  get lightZ() { return this.#targetZ; }
  set lightZ(val) {
    const next = clamp(val, 0.15, 1.6);
    this.#lightOverridden = false;
    if (this.getAttribute('light-z') === String(next)) {
      this.#setAxisTarget('z', next);
    } else {
      this.setAttribute('light-z', String(next));
    }
  }

  get kelvin() {
    const raw = Number(this.getAttribute('kelvin'));
    return Number.isFinite(raw) && this.hasAttribute('kelvin') ? clamp(raw, 1800, 12000) : DEFAULT_LIGHT.kelvin;
  }
  set kelvin(val) {
    this.setAttribute('kelvin', String(Math.round(clamp(val, 1800, 12000))));
  }

  get intensity() {
    const raw = Number(this.getAttribute('intensity'));
    return Number.isFinite(raw) && this.hasAttribute('intensity') ? clamp(raw, 0, 3) : DEFAULT_LIGHT.intensity;
  }
  set intensity(val) {
    this.setAttribute('intensity', String(clamp(val, 0, 3)));
  }

  get rim() {
    const raw = Number(this.getAttribute('rim'));
    return Number.isFinite(raw) && this.hasAttribute('rim') ? clamp(raw, 0, 2) : DEFAULT_LIGHT.rim;
  }
  set rim(val) {
    this.setAttribute('rim', String(clamp(val, 0, 2)));
  }

  get ambient() {
    const raw = Number(this.getAttribute('ambient'));
    return Number.isFinite(raw) && this.hasAttribute('ambient') ? clamp(raw, 0, 1.5) : DEFAULT_LIGHT.ambient;
  }
  set ambient(val) {
    this.setAttribute('ambient', String(clamp(val, 0, 1.5)));
  }

  get specular() {
    const raw = Number(this.getAttribute('specular'));
    return Number.isFinite(raw) && this.hasAttribute('specular') ? clamp(raw, 0, 1.5) : DEFAULT_LIGHT.specular;
  }
  set specular(val) {
    this.setAttribute('specular', String(clamp(val, 0, 1.5)));
  }

  get normalScale() {
    const raw = Number(this.getAttribute('normal-scale'));
    return Number.isFinite(raw) && this.hasAttribute('normal-scale') ? clamp(raw, 0.2, 8) : DEFAULT_LIGHT.normalScale;
  }
  set normalScale(val) {
    this.setAttribute('normal-scale', String(clamp(val, 0.2, 8)));
  }

  get motion() {
    const raw = this.getAttribute('motion') || 'still';
    return VALID_MOTIONS.includes(raw) ? raw : 'still';
  }
  set motion(val) {
    this.setAttribute('motion', VALID_MOTIONS.includes(val) ? val : 'still');
  }

  get aspect() { return this.getAttribute('aspect') ?? 'auto'; }
  set aspect(val) {
    if (val) this.setAttribute('aspect', String(val));
    else this.removeAttribute('aspect');
  }

  get hoverTrack() { return this.hasAttribute('hover-track'); }
  set hoverTrack(on) { this.toggleAttribute('hover-track', Boolean(on)); }

  get showGizmo() { return this.hasAttribute('show-gizmo'); }
  set showGizmo(on) { this.toggleAttribute('show-gizmo', Boolean(on)); }

  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(on) { this.toggleAttribute('disabled', Boolean(on)); }

  get crossOrigin() { return this.getAttribute('crossorigin') ?? ''; }
  set crossOrigin(val) {
    if (val) this.setAttribute('crossorigin', String(val));
    else this.removeAttribute('crossorigin');
  }

  connectedCallback() {
    if (!this.#canvas || !this.#stage) return;
    if (!this.#lightOverridden) {
      this.#syncLightAttrsFromDom(true);
    }
    if (!this.#renderer) {
      this.#renderer = new RelightRenderer(this.#canvas, {
        preserveDrawingBuffer: this.hasAttribute('preserve-drawing-buffer'),
        prefer2d: this.hasAttribute('renderer-2d'),
      });
    }
    this.#syncAriaLabel();
    this.#syncAspectStyle();
    this.#attachDomObservers();
    this.#attachInteractionListeners();

    const desiredKey = `${this.src}\n${this.depthSrc}\n${this.crossOrigin}`;
    if (this.src && (!this.#colorAsset || this.#loadedAssetKey !== desiredKey)) {
      this.#scheduleAssetReload();
    } else if (this.#colorAsset) {
      this.#reuploadCachedTextures();
      this.#resizeCanvas();
      this.#renderNow();
    } else {
      this.#resizeCanvas();
      this.#updateReticleOverlay(this.#smoothX, this.#smoothY);
    }
    this.#ensureLoop();
  }

  disconnectedCallback() {
    this.#stopLoop();
    if (this.#stage) {
      delete this.#stage.dataset.dragging;
    }
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    this.#intersectionObserver?.disconnect();
    this.#intersectionObserver = null;
    if (this.#motionMql) {
      this.#motionMql.removeEventListener('change', this.#onMotionPrefChange);
      this.#motionMql = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.#onVisibilityChange);
    }
    if (this.#renderer) {
      this.#renderer.dispose();
      this.#renderer = null;
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (oldVal === newVal) return;
    if (name === 'alt') {
      this.#syncAriaLabel();
      return;
    }
    if (name === 'aspect') {
      this.#syncAspectStyle();
      this.#resizeCanvas();
      this.#renderNow();
      return;
    }
    if (name === 'light-x' || name === 'light-y' || name === 'light-z') {
      this.#lightOverridden = false;
      this.#syncLightAttrsFromDom(false, name);
      return;
    }
    if (
      name === 'kelvin' ||
      name === 'intensity' ||
      name === 'rim' ||
      name === 'ambient' ||
      name === 'specular' ||
      name === 'motion' ||
      name === 'show-gizmo'
    ) {
      this.#needsDraw = true;
      if (this.isConnected) {
        this.#renderNow();
        this.#ensureLoop();
      }
      return;
    }
    if (name === 'normal-scale') {
      this.#rebuildNormalMap();
      if (this.isConnected) {
        if (this.#renderer && this.#normalMap) {
          this.#renderer.uploadNormalDepth(this.#normalMap);
        }
        this.#needsDraw = true;
        this.#renderNow();
      }
      return;
    }
    if ((name === 'preserve-drawing-buffer' || name === 'renderer-2d') && this.isConnected && this.#stage && this.#canvas) {
      this.#renderer?.dispose();
      const freshCanvas = document.createElement('canvas');
      freshCanvas.setAttribute('part', 'canvas');
      this.#canvas.replaceWith(freshCanvas);
      this.#canvas = freshCanvas;
      this.#bindCanvasEvents(freshCanvas);
      this.#renderer = new RelightRenderer(freshCanvas, {
        preserveDrawingBuffer: this.hasAttribute('preserve-drawing-buffer'),
        prefer2d: this.hasAttribute('renderer-2d'),
      });
      this.#reuploadCachedTextures();
      this.#resizeCanvas();
      this.#renderNow();
      return;
    }
    if (name === 'src' || name === 'crossorigin') {
      this.#colorAsset = null;
      this.#loadedAssetKey = '';
    }
    if (name === 'depth-src') {
      this.#depthField = null;
      this.#normalMap = null;
      this.#depthReady = false;
      this.#loadedAssetKey = '';
    }
    if (name === 'src' || name === 'depth-src' || name === 'crossorigin') {
      if (!this.src) {
        this.#loadToken++;
      } else if (this.isConnected) {
        this.#scheduleAssetReload();
      }
    }
  }

  setLightPosition(x, y, z = this.#targetZ, immediate = false) {
    this.#lightOverridden = true;
    this.#targetX = clamp(x, -1.25, 1.25);
    this.#targetY = clamp(y, -1.25, 1.25);
    this.#targetZ = clamp(z, 0.15, 1.6);
    if (immediate || !this.isConnected || this.#prefersReducedMotion) {
      this.#smoothX = this.#targetX;
      this.#smoothY = this.#targetY;
      this.#smoothZ = this.#targetZ;
      this.#needsDraw = true;
      if (this.isConnected) this.#renderNow();
    } else {
      this.#needsDraw = true;
      this.#ensureLoop();
    }
    this.#emitLightChange();
  }

  resetLight(immediate = false) {
    this.setLightPosition(DEFAULT_LIGHT.x, DEFAULT_LIGHT.y, DEFAULT_LIGHT.z, immediate);
  }

  setDepthData(values, width, height, options = {}) {
    const maxDim = clamp(options.maxDimension ?? MAX_DEPTH_DIMENSION, 8, MAX_DEPTH_DIMENSION);
    const resampled = downsampleDepthField(values, width, height, maxDim);
    this.#depthField = resampled;
    this.#depthReady = true;
    this.#normalMap = reconstructNormalsFromDepth(resampled.values, resampled.width, resampled.height, {
      maxDimension: maxDim,
      normalScale: options.normalScale ?? this.normalScale,
      smoothPasses: options.smoothPasses ?? 3,
    });
    if (this.#renderer) {
      this.#renderer.uploadNormalDepth(this.#normalMap);
      this.#needsDraw = true;
      this.#renderNow();
    }
  }

  clearDepthData() {
    this.#depthField = null;
    this.#rebuildNormalMap();
    if (this.#renderer && this.#normalMap) {
      this.#renderer.uploadNormalDepth(this.#normalMap);
      this.#needsDraw = true;
      this.#renderNow();
    }
  }

  getNormalDataUrl() {
    if (!this.#normalMap || typeof document === 'undefined') return '';
    const { width, height, data } = this.#normalMap;
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    if (!ctx) return '';
    const imgData = ctx.createImageData(width, height);
    for (let i = 0; i < data.length; i += 4) {
      imgData.data[i] = data[i];
      imgData.data[i + 1] = data[i + 1];
      imgData.data[i + 2] = data[i + 2];
      imgData.data[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    const url = c.toDataURL('image/png');
    c.width = 1;
    c.height = 1;
    return url;
  }

  getState() {
    const effMotion = this.#prefersReducedMotion ? 'still' : this.motion;
    const pos = computeLightPosition(effMotion, this.#phase, this.#smoothX, this.#smoothY, this.#smoothZ);
    return {
      renderer: this.#renderer?.mode || 'none',
      webglVersion: this.#renderer?.webglVersion || 0,
      contextLost: Boolean(this.#renderer?.contextLost),
      motion: this.motion,
      lightX: pos.x,
      lightY: pos.y,
      lightZ: pos.z,
      kelvin: this.kelvin,
      intensity: this.intensity,
      rim: this.rim,
      ambient: this.ambient,
      specular: this.specular,
      normalScale: this.normalScale,
      hasImage: Boolean(this.#colorAsset),
      hasDepth: this.#depthReady,
      normalMode: this.#normalMap?.mode || 'spherical-cap',
      textureWidth: this.#colorAsset?.width || 0,
      textureHeight: this.#colorAsset?.height || 0,
      naturalWidth: this.#colorAsset?.naturalWidth || 0,
      naturalHeight: this.#colorAsset?.naturalHeight || 0,
      depthWidth: this.#normalMap?.width || 0,
      depthHeight: this.#normalMap?.height || 0,
      reducedMotion: this.#prefersReducedMotion,
      offscreenPaused: !this.#isVisible,
      rafActive: Boolean(this.#rafId),
    };
  }

  #setAxisTarget(axis, value, immediate = false) {
    if (axis === 'x') this.#targetX = value;
    else if (axis === 'y') this.#targetY = value;
    else if (axis === 'z') this.#targetZ = value;
    this.#needsDraw = true;
    if (immediate || !this.isConnected || this.#prefersReducedMotion) {
      this.#smoothX = this.#targetX;
      this.#smoothY = this.#targetY;
      this.#smoothZ = this.#targetZ;
      if (this.isConnected) this.#renderNow();
    } else {
      this.#ensureLoop();
    }
  }

  #syncLightAttrsFromDom(initialSeed = false, changedAttr = '') {
    if (!changedAttr || changedAttr === 'light-x') {
      const raw = this.getAttribute('light-x');
      const parsed = raw !== null ? Number(raw) : Number.NaN;
      const next = Number.isFinite(parsed) ? clamp(parsed, -1.25, 1.25) : DEFAULT_LIGHT.x;
      this.#setAxisTarget('x', next, initialSeed);
    }
    if (!changedAttr || changedAttr === 'light-y') {
      const raw = this.getAttribute('light-y');
      const parsed = raw !== null ? Number(raw) : Number.NaN;
      const next = Number.isFinite(parsed) ? clamp(parsed, -1.25, 1.25) : DEFAULT_LIGHT.y;
      this.#setAxisTarget('y', next, initialSeed);
    }
    if (!changedAttr || changedAttr === 'light-z') {
      const raw = this.getAttribute('light-z');
      const parsed = raw !== null ? Number(raw) : Number.NaN;
      const next = Number.isFinite(parsed) ? clamp(parsed, 0.15, 1.6) : DEFAULT_LIGHT.z;
      this.#setAxisTarget('z', next, initialSeed);
    }
  }

  #syncAriaLabel() {
    if (!this.#stage) return;
    const alt = this.getAttribute('alt');
    this.#stage.setAttribute(
      'aria-label',
      alt || 'Interactive 3D relit portrait. Drag or use arrow keys to move key light.',
    );
  }

  #syncAspectStyle() {
    const ratio = resolveAspectRatio(
      this.aspect,
      this.#colorAsset?.naturalWidth || 0,
      this.#colorAsset?.naturalHeight || 0,
    );
    this.style.setProperty('--rp-aspect', String(ratio));
  }

  #resizeCanvas() {
    if (!this.#renderer || !this.#stage) return;
    const rect = this.#stage.getBoundingClientRect();
    const w = rect.width || this.clientWidth || 320;
    const h = rect.height || this.clientHeight || 400;
    this.#renderer.resize(w, h, 2);
    this.#needsDraw = true;
  }

  #rebuildNormalMap() {
    const scale = this.normalScale;
    if (this.#depthField) {
      this.#normalMap = reconstructNormalsFromDepth(
        this.#depthField.values,
        this.#depthField.width,
        this.#depthField.height,
        { normalScale: scale, smoothPasses: 3 },
      );
      this.#depthReady = true;
    } else {
      const curvature = clamp(0.48 + scale * 0.125, 0.32, 0.94);
      this.#normalMap = createSphericalCapNormals(192, 240, { curvature });
      this.#depthReady = false;
    }
  }

  #reuploadCachedTextures() {
    if (!this.#renderer) return;
    if (this.#colorAsset) {
      this.#renderer.uploadColor(
        this.#colorAsset.source,
        this.#colorAsset.width,
        this.#colorAsset.height,
      );
    }
    if (!this.#normalMap) {
      this.#rebuildNormalMap();
    }
    if (this.#normalMap) {
      this.#renderer.uploadNormalDepth(this.#normalMap);
    }
  }

  #updateReticleOverlay(lx, ly) {
    const ux = clamp01(lx * 0.5 + 0.5) * 100;
    const uy = clamp01(0.5 - ly * 0.5) * 100;
    const rgb = kelvinToRgb(this.kelvin);
    const r = Math.round(rgb[0] * 255);
    const g = Math.round(rgb[1] * 255);
    const b = Math.round(rgb[2] * 255);
    this.style.setProperty('--rp-gx', `${ux.toFixed(2)}%`);
    this.style.setProperty('--rp-gy', `${uy.toFixed(2)}%`);
    this.style.setProperty('--rp-light-tint', `rgba(${r}, ${g}, ${b}, 0.55)`);
  }

  #renderNow() {
    if (!this.#renderer || !this.#colorAsset) return;
    const effectiveMotion = this.#prefersReducedMotion ? 'still' : this.motion;
    const pos = computeLightPosition(
      effectiveMotion,
      this.#phase,
      this.#smoothX,
      this.#smoothY,
      this.#smoothZ,
    );
    this.#updateReticleOverlay(pos.x, pos.y);
    this.#renderer.render({
      x: pos.x,
      y: pos.y,
      z: pos.z,
      kelvin: this.kelvin,
      intensity: this.intensity,
      rim: this.rim,
      ambient: this.ambient,
      specular: this.specular,
    });
    this.#needsDraw = false;
  }

  #scheduleAssetReload() {
    ++this.#loadToken;
    if (this.#reloadQueued) return;
    this.#reloadQueued = true;
    queueMicrotask(() => {
      this.#reloadQueued = false;
      if (this.isConnected && this.#renderer) {
        void this.#reloadAssets();
      }
    });
  }

  async #reloadAssets() {
    if (!this.#renderer) return;
    if (!this.src) {
      this.#loadToken++;
      this.#colorAsset = null;
      return;
    }
    const reqSrc = this.src;
    const reqDepth = this.depthSrc;
    const reqCors = this.crossOrigin;
    const token = ++this.#loadToken;
    let colorRevoke = '';
    let depthRevoke = '';
    try {
      const colorPromise = loadImageSource(reqSrc, reqCors);
      const depthPromise = reqDepth
        ? loadImageSource(reqDepth, reqCors).catch(() => null)
        : Promise.resolve(null);

      const [colorRes, depthRes] = await Promise.all([colorPromise, depthPromise]);
      colorRevoke = colorRes.revokeUrl;
      depthRevoke = depthRes?.revokeUrl || '';

      if (token !== this.#loadToken || !this.isConnected || !this.#renderer) {
        if (colorRevoke) URL.revokeObjectURL(colorRevoke);
        if (depthRevoke) URL.revokeObjectURL(depthRevoke);
        return;
      }

      const maxTex = this.#renderer.maxTextureSize || MAX_COLOR_DIMENSION;
      this.#colorAsset = prepareClampedColorSource(colorRes.img, maxTex);

      if (this.depthSrc) {
        if (depthRes?.img) {
          try {
            this.#depthField = extractDepthFieldFromImage(depthRes.img);
          } catch {
            this.#depthField = null;
          }
        } else {
          this.#depthField = null;
        }
      }
      this.#rebuildNormalMap();
      this.#reuploadCachedTextures();
      this.#loadedAssetKey = `${reqSrc}\n${reqDepth}\n${reqCors}`;

      if (colorRevoke) URL.revokeObjectURL(colorRevoke);
      if (depthRevoke) URL.revokeObjectURL(depthRevoke);

      this.#syncAspectStyle();
      this.#resizeCanvas();
      this.#renderNow();

      this.dispatchEvent(
        new CustomEvent('relight-ready', {
          bubbles: true,
          composed: true,
          detail: {
            renderer: this.#renderer.mode,
            webglVersion: this.#renderer.webglVersion,
            width: this.#colorAsset.width,
            height: this.#colorAsset.height,
            naturalWidth: this.#colorAsset.naturalWidth,
            naturalHeight: this.#colorAsset.naturalHeight,
            depthWidth: this.#normalMap?.width || 0,
            depthHeight: this.#normalMap?.height || 0,
            hasDepthMap: this.#depthReady,
            normalMode: this.#normalMap?.mode || 'spherical-cap',
          },
        }),
      );
      this.#ensureLoop();
    } catch (err) {
      if (colorRevoke) URL.revokeObjectURL(colorRevoke);
      if (depthRevoke) URL.revokeObjectURL(depthRevoke);
      if (token !== this.#loadToken) return;
      this.dispatchEvent(
        new CustomEvent('relight-error', {
          bubbles: true,
          composed: true,
          detail: { message: err instanceof Error ? err.message : 'Failed to load relighting assets' },
        }),
      );
    }
  }

  #emitLightChange() {
    this.dispatchEvent(
      new CustomEvent('relight-change', {
        bubbles: true,
        composed: true,
        detail: {
          lightX: this.#targetX,
          lightY: this.#targetY,
          lightZ: this.#targetZ,
          kelvin: this.kelvin,
        },
      }),
    );
  }

  #onMotionPrefChange = (ev) => {
    this.#prefersReducedMotion = Boolean(ev.matches);
    if (this.#prefersReducedMotion) {
      this.#smoothX = this.#targetX;
      this.#smoothY = this.#targetY;
      this.#smoothZ = this.#targetZ;
      this.#stopLoop();
    }
    this.#needsDraw = true;
    this.#renderNow();
    this.#ensureLoop();
  };

  #onVisibilityChange = () => {
    if (typeof document !== 'undefined' && !document.hidden) {
      this.#lastTick = performance.now();
      this.#needsDraw = true;
      this.#renderNow();
      this.#ensureLoop();
    } else {
      this.#stopLoop();
    }
  };

  #attachDomObservers() {
    if (typeof ResizeObserver !== 'undefined' && !this.#resizeObserver && this.#stage) {
      this.#resizeObserver = new ResizeObserver(() => {
        this.#resizeCanvas();
        this.#renderNow();
      });
      this.#resizeObserver.observe(this.#stage);
    }
    if (typeof IntersectionObserver !== 'undefined' && !this.#intersectionObserver) {
      this.#intersectionObserver = new IntersectionObserver((entries) => {
        const entry = entries[0];
        this.#isVisible = entry ? entry.isIntersecting : true;
        if (this.#isVisible) {
          this.#lastTick = performance.now();
          if (this.#needsDraw) this.#renderNow();
          this.#ensureLoop();
        } else {
          this.#stopLoop();
        }
      });
      this.#intersectionObserver.observe(this);
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && !this.#motionMql) {
      this.#motionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.#prefersReducedMotion = this.#motionMql.matches;
      this.#motionMql.addEventListener('change', this.#onMotionPrefChange);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.#onVisibilityChange);
      document.addEventListener('visibilitychange', this.#onVisibilityChange);
    }
  }

  #bindCanvasEvents(canvas) {
    if (this.#boundCanvas === canvas) return;
    this.#boundCanvas = canvas;

    canvas.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault();
      this.#stopLoop();
      this.#renderer?.markContextLost();
      this.dispatchEvent(new CustomEvent('relight-context-lost', { bubbles: true, composed: true }));
    });

    canvas.addEventListener('webglcontextrestored', () => {
      if (!this.#renderer) return;
      this.#renderer.init();
      this.#reuploadCachedTextures();
      this.#resizeCanvas();
      this.#renderNow();
      this.#ensureLoop();
      this.dispatchEvent(new CustomEvent('relight-context-restored', { bubbles: true, composed: true }));
    });
  }

  #attachInteractionListeners() {
    if (this.#canvas) {
      this.#bindCanvasEvents(this.#canvas);
    }
    if (this.#boundStageListeners || !this.#stage) return;
    this.#boundStageListeners = true;
    const stage = this.#stage;

    const updateFromClient = (clientX, clientY) => {
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = clamp(((clientX - rect.left) / rect.width - 0.5) * 2, -1, 1);
      const ny = clamp((0.5 - (clientY - rect.top) / rect.height) * 2, -1, 1);
      this.setLightPosition(nx, ny, this.#targetZ, this.#prefersReducedMotion);
    };

    stage.addEventListener('pointerdown', (ev) => {
      if (this.disabled || !ev.isPrimary || ev.button !== 0) return;
      stage.setPointerCapture?.(ev.pointerId);
      stage.dataset.dragging = '1';
      updateFromClient(ev.clientX, ev.clientY);
    });

    stage.addEventListener('pointermove', (ev) => {
      if (this.disabled) return;
      const captured = stage.hasPointerCapture?.(ev.pointerId) || stage.dataset.dragging === '1';
      if (captured || (this.hoverTrack && ev.pointerType === 'mouse')) {
        updateFromClient(ev.clientX, ev.clientY);
      }
    });

    const endDrag = (ev) => {
      if (ev && stage.hasPointerCapture?.(ev.pointerId)) {
        try {
          stage.releasePointerCapture(ev.pointerId);
        } catch {
          // Ignore if already released
        }
      }
      delete stage.dataset.dragging;
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('lostpointercapture', () => {
      delete stage.dataset.dragging;
    });

    stage.addEventListener('dblclick', () => {
      if (!this.disabled) this.resetLight(this.#prefersReducedMotion);
    });

    stage.addEventListener('keydown', (ev) => {
      if (this.disabled) return;
      const step = 0.14;
      let nextX = this.#targetX;
      let nextY = this.#targetY;
      let nextZ = this.#targetZ;
      if (ev.key === 'ArrowLeft') nextX = clamp(nextX - step, -1, 1);
      else if (ev.key === 'ArrowRight') nextX = clamp(nextX + step, -1, 1);
      else if (ev.key === 'ArrowUp') nextY = clamp(nextY + step, -1, 1);
      else if (ev.key === 'ArrowDown') nextY = clamp(nextY - step, -1, 1);
      else if (ev.key === '+' || ev.key === '=') nextZ = clamp(nextZ + 0.08, 0.15, 1.6);
      else if (ev.key === '-' || ev.key === '_') nextZ = clamp(nextZ - 0.08, 0.15, 1.6);
      else if (ev.key === 'Home' || ev.key === '0') {
        nextX = DEFAULT_LIGHT.x;
        nextY = DEFAULT_LIGHT.y;
        nextZ = DEFAULT_LIGHT.z;
      } else return;
      ev.preventDefault();
      this.setLightPosition(nextX, nextY, nextZ, this.#prefersReducedMotion);
    });
  }

  #needsAnimation() {
    const hidden = typeof document !== 'undefined' && document.hidden;
    if (!this.isConnected || hidden || !this.#isVisible || !this.#colorAsset) return false;
    if (this.#renderer?.contextLost) return false;
    const effectiveMotion = this.#prefersReducedMotion ? 'still' : this.motion;
    const animating = effectiveMotion !== 'still';
    const settling =
      !this.#prefersReducedMotion &&
      (Math.abs(this.#targetX - this.#smoothX) >= 0.0005 ||
        Math.abs(this.#targetY - this.#smoothY) >= 0.0005 ||
        Math.abs(this.#targetZ - this.#smoothZ) >= 0.0005);
    return animating || settling || this.#needsDraw;
  }

  #ensureLoop() {
    if (this.#rafId || typeof requestAnimationFrame !== 'function') return;
    if (!this.#needsAnimation()) return;
    this.#lastTick = performance.now();
    const tick = (now) => {
      this.#rafId = 0;
      if (!this.isConnected || this.#renderer?.contextLost) return;
      const hidden = typeof document !== 'undefined' && document.hidden;
      if (hidden || !this.#isVisible || !this.#colorAsset) return;

      const dt = Math.min(0.05, Math.max(0, (now - this.#lastTick) / 1000));
      this.#lastTick = now;

      const effectiveMotion = this.#prefersReducedMotion ? 'still' : this.motion;
      const animating = effectiveMotion !== 'still';
      const settling =
        !this.#prefersReducedMotion &&
        (Math.abs(this.#targetX - this.#smoothX) >= 0.0005 ||
          Math.abs(this.#targetY - this.#smoothY) >= 0.0005 ||
          Math.abs(this.#targetZ - this.#smoothZ) >= 0.0005);

      if (animating) {
        this.#phase = (this.#phase + dt * 1.25) % (Math.PI * 2);
      }
      if (settling) {
        this.#smoothX = damp(this.#smoothX, this.#targetX, 14, dt);
        this.#smoothY = damp(this.#smoothY, this.#targetY, 14, dt);
        this.#smoothZ = damp(this.#smoothZ, this.#targetZ, 14, dt);
      } else {
        this.#smoothX = this.#targetX;
        this.#smoothY = this.#targetY;
        this.#smoothZ = this.#targetZ;
      }

      if (animating || settling || this.#needsDraw) {
        this.#renderNow();
      }

      const stillSettling =
        !this.#prefersReducedMotion &&
        (Math.abs(this.#targetX - this.#smoothX) >= 0.0005 ||
          Math.abs(this.#targetY - this.#smoothY) >= 0.0005 ||
          Math.abs(this.#targetZ - this.#smoothZ) >= 0.0005);
      if (animating || stillSettling || this.#needsDraw) {
        this.#rafId = requestAnimationFrame(tick);
      }
    };
    this.#rafId = requestAnimationFrame(tick);
  }

  #stopLoop() {
    if (this.#rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.#rafId);
    }
    this.#rafId = 0;
  }
}

export function registerRelightPortrait(tagName = 'relight-portrait') {
  if (typeof customElements === 'undefined') return false;
  if (!customElements.get(tagName)) {
    customElements.define(tagName, RelightPortraitElement);
    return true;
  }
  return false;
}

if (typeof customElements !== 'undefined') {
  registerRelightPortrait('relight-portrait');
}
