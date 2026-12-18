# Show HN Draft

## Title Options

1. `Show HN: <relight-portrait> – Zero-dependency <13KB WebGL 2.5D portrait relighting component`
2. `Show HN: A zero-dependency MIT Web Component for 2.5D depth-to-normal portrait relighting`

## Post Body

Hey HN,

After open-sourcing a small WebGL depth-parallax element, several developers asked about the other half of 2.5D photography: reconstructing surface normals from a single photo + grayscale depth map so you can drag a 3D studio key light, shift Kelvin color temperature, and dial in a side-back rim light without shipping Three.js.

I extracted that shading pipeline from https://malette.app/relight/ into a standalone, zero-dependency, MIT-licensed Custom Element (`<relight-portrait>`, ~12.9 KB gzipped).

Usage is plain HTML:

```html
<script type="module" src="./dist/relight-portrait.min.js"></script>
<relight-portrait
  src="portrait.jpg"
  depth-src="portrait-depth.png"
  kelvin="4600"
  rim="0.45"
></relight-portrait>
```

A few details that mattered in practice to make 2.5D relighting look photographic rather than plastic:

1. **Float32 binomial pre-smoothing before Sobel derivatives**: 8-bit PNG depth maps have `1/255` quantization plateaus. Taking `dFdx/dFdy` or raw finite differences directly on an 8-bit texture produces contour staircases under grazing light. Downsampling the depth grid (`<= 512 px`), running 3 separable passes of `[0.25, 0.5, 0.25]` smoothing in `Float32Array`, and packing `(nx, ny, nz, smoothedDepth)` into a single `RGBA8` texture eliminates terracing completely.
2. **Analytic C1 spherical-cap fallback**: If `depth-src` is omitted (or fails to load), the component generates an analytic smooth spherical-cap normal field tapered with a `smoothstep` skirt so portraits still get natural 3D key + rim falloff without a hard circle boundary on the background.
3. **Linear-space wrap diffuse + opposite-side Fresnel rim**: Shading happens in linearized albedo (`gamma 2.2`) using a soft wrap-Lambertian point light (`(N·L + 0.22) / 1.22`), Planckian locus Kelvin-to-RGB color temperature (`1800 K`–`12000 K`), and a grazing Fresnel rim term (`(1 - N·V)^1.85`) biased opposite the key light vector, followed by soft highlight shoulder compression.
4. **Strict VRAM & battery budgets**: Input photos are downsampled to `<= 2048 px`, `IntersectionObserver` and `document.visibilitychange` halt `requestAnimationFrame` offscreen (`0 FPS` at rest in `still` mode), `prefers-reduced-motion: reduce` disables idle orbital sweeps, and `webglcontextlost` / `disconnectedCallback` release GPU textures, buffers, and programs cleanly (with a Canvas 2D fallback if WebGL is unavailable).

If you want to test on your own photos without pre-computing a depth map first, the full browser studio runs neural depth estimation and portrait relighting at:
- https://malette.app/relight/
- https://malette.app/3d-photo/

Would love feedback on the normal smoothing vs. detail tradeoff, mobile touch drag ergonomics, or multi-light presets you'd find useful.
