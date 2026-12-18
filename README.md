# `<relight-portrait>`

A **zero-dependency, MIT-licensed, <15 KB gzipped** WebGL Custom Element (`<relight-portrait>`) for 2.5D surface normal reconstruction from grayscale depth maps and real-time 3D studio portrait relighting.

- **Zero runtime dependencies** — raw WebGL2 / WebGL1 fragment shader with automatic Canvas 2D graceful degradation (no Three.js or bundler required).
- **Smoothed depth-to-normal reconstruction + spherical-cap fallback** — 3-pass separable Float32 binomial smoothing + 3x3 Sobel gradient surface reconstruction eliminates 8-bit depth terracing; automatically falls back to an analytic C1-continuous spherical-cap normal field when no depth map is supplied.
- **Physical-inspired 3D studio rig** — pointer/touch drag and keyboard arrow positioning of a 3D point key light (`x, y, z`), correlated color temperature (`1800 K`–`12000 K` Planckian RGB approximation), Fresnel side-back rim light, Blinn-Phong specular sheen, and ambient fill.
- **Bounded memory & battery-conscious** — clamps input color textures to `<= 2048 px` and depth/normal grids to `<= 512 px`, halts `requestAnimationFrame` offscreen (`IntersectionObserver`) and at rest (`0 FPS` when idle in `still` mode), respects `prefers-reduced-motion: reduce`, and releases GPU resources on `webglcontextlost` and `disconnectedCallback`.

> **Need automatic neural depth maps or full portrait relighting from any single photo?**  
> Try the interactive browser tools (zero-install neural depth estimation, multi-light portrait relighting, and high-res export) at **[malette.app/relight](https://malette.app/relight/)** and **[malette.app/3d-photo](https://malette.app/3d-photo/)**.

## Quick Start

### 1. HTML + ES Module

```html
<script type="module" src="./dist/relight-portrait.min.js"></script>

<relight-portrait
  src="./portrait.jpg"
  depth-src="./portrait-depth.png"
  light-x="-0.42"
  light-y="0.34"
  light-z="0.72"
  kelvin="4600"
  intensity="1.2"
  rim="0.45"
  ambient="0.26"
  aspect="4:5"
  alt="Portrait with interactive 3D studio relighting"
></relight-portrait>
```

### 2. JavaScript / TypeScript API

```js
import 'relight-portrait';

const portrait = document.querySelector('relight-portrait');

// Move the 3D key light programmatically (x, y in [-1, 1], z in [0.15, 1.6])
portrait.setLightPosition(0.55, 0.28, 0.68);

// Or feed a normalized Float32Array [0..1] depth buffer directly (auto-clamped <= 512 px)
portrait.setDepthData(float32DepthValues, 256, 320, { normalScale: 2.4, smoothPasses: 3 });
```

## Attributes & Properties

| Attribute | Property | Default | Description |
| :--- | :--- | :--- | :--- |
| `src` | `src` | `""` | Source color image URL, blob URL, or data URL (auto-downsampled to `<= 2048 px`). |
| `depth-src` | `depthSrc` | `""` | Optional grayscale depth map (`white` = near, `black` = far, clamped `<= 512 px`). Falls back to analytic smooth spherical-cap normals if omitted. |
| `light-x` | `lightX` | `-0.38` | Horizontal 3D key light coordinate (`-1.25` left to `+1.25` right). |
| `light-y` | `lightY` | `0.32` | Vertical 3D key light coordinate (`-1.25` bottom to `+1.25` top). |
| `light-z` | `lightZ` | `0.72` | Key light elevation above the surface plane (`0.15` grazing to `1.6` broad). |
| `kelvin` | `kelvin` | `4800` | Correlated color temperature in Kelvin (`1800` warm candle to `12000` cool sky). |
| `intensity` | `intensity` | `1.15` | Key light intensity multiplier (`0` to `3`). |
| `rim` | `rim` | `0.42` | Side-back Fresnel contour rim light strength (`0` to `2`). |
| `ambient` | `ambient` | `0.28` | Ambient darkroom fill level (`0` to `1.5`). |
| `specular` | `specular` | `0.42` | Specular highlight intensity (`0` to `1.5`). |
| `normal-scale` | `normalScale` | `2.4` | Depth gradient steepness multiplier (`0.2` to `8`). |
| `motion` | `motion` | `"still"` | Idle light animation: `"still"` (`0` idle RAF), `"orbit"`, or `"sweep"`. Auto-pauses under `prefers-reduced-motion: reduce`. |
| `aspect` | `aspect` | `"auto"` | Container aspect ratio (`"4:5"`, `"1:1"`, `"16:10"`, or `"auto"`), with `object-fit: cover` UV projection. |
| `show-gizmo` | `showGizmo` | `false` | Keeps the Kelvin-tinted light position reticle visible when not actively dragging. |
| `hover-track` | `hoverTrack` | `false` | Updates light position on mouse hover in addition to pointer/touch drag. |
| `disabled` | `disabled` | `false` | Disables pointer, touch, and keyboard interaction. |
| `crossorigin` | `crossOrigin` | `""` | CORS mode (`"anonymous"` or `"use-credentials"`). |
| `preserve-drawing-buffer` | — | `false` | Retains WebGL drawing buffer for `canvas.toDataURL()` / snapshot readback. |
| `alt` | — | — | Accessible label applied to the interactive shadow stage. |

## Methods & Events

- `setLightPosition(x, y, z?, immediate?)` — Position the 3D key light; eases smoothly unless `immediate` or `prefers-reduced-motion: reduce` is active.
- `resetLight(immediate?)` — Restore default studio Rembrandt key position.
- `setDepthData(values, width, height, options?)` — Reconstruct normals directly from a `Float32Array` (`0..1`) depth grid (clamped to `<= 512 px`).
- `clearDepthData()` — Revert to analytic smooth spherical-cap normals.
- `getNormalDataUrl()` — Export the active reconstructed tangent-space normal map as a `data:image/png` URL for debugging.
- `getState()` — Returns `{ renderer, webglVersion, contextLost, motion, lightX, lightY, lightZ, kelvin, intensity, rim, ambient, hasImage, hasDepth, normalMode, textureWidth, textureHeight, depthWidth, depthHeight, reducedMotion, offscreenPaused, rafActive }`.
- Events: `relight-ready`, `relight-change`, `relight-error`, `relight-context-lost`, `relight-context-restored`.

## Generating Depth Maps & Online Relighting Studio

`<relight-portrait>` accepts any standard grayscale depth map where brighter values (`255`) are closer to the camera and darker values (`0`) are farther away. To test neural depth generation and multi-light portrait relighting right in your browser:

- **[https://malette.app/relight/](https://malette.app/relight/)** — Interactive 3D portrait relighting studio in the browser.
- **[https://malette.app/3d-photo/](https://malette.app/3d-photo/)** — Client-side monocular depth estimation and 3D parallax camera motion.

## Local Build, Tests & Offline Demo

```bash
npm run build         # Bundles dist/relight-portrait.min.js and verifies <15 KB gzip budget
npm test              # Runs zero-dependency Node unit, normal-math & repository hygiene tests
npm run test:browser  # Runs offline Playwright WebGL checks across 1440x900 & 390x844 light/dark
npm run demo          # Serves the 100% offline interactive demo at http://127.0.0.1:4175/demo/
```

## License

MIT — see [LICENSE](./LICENSE).
