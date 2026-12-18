import '../src/index.js';
import { createOfflineSamples } from './samples.js';

const viewer = document.getElementById('viewer');
const themeBtn = document.getElementById('theme-toggle');
const sceneGroup = document.getElementById('scene-buttons');
const presetButtons = [...document.querySelectorAll('[data-preset]')];
const motionButtons = [...document.querySelectorAll('[data-motion]')];

const kelvinInput = document.getElementById('kelvin-input');
const kelvinOutput = document.getElementById('kelvin-output');
const intensityInput = document.getElementById('intensity-input');
const intensityOutput = document.getElementById('intensity-output');
const rimInput = document.getElementById('rim-input');
const rimOutput = document.getElementById('rim-output');
const ambientInput = document.getElementById('ambient-input');
const ambientOutput = document.getElementById('ambient-output');
const lightzInput = document.getElementById('lightz-input');
const lightzOutput = document.getElementById('lightz-output');

const statusRenderer = document.getElementById('status-renderer');
const statusLight = document.getElementById('status-light');
const statusDims = document.getElementById('status-dims');

const normalsToggle = document.getElementById('toggle-normals');
const normalsPanel = document.getElementById('normal-inspector');
const normalsImg = document.getElementById('normal-preview-img');
const normalsNote = document.getElementById('normal-preview-note');
const fallbackToggle = document.getElementById('toggle-fallback');
const gizmoToggle = document.getElementById('toggle-gizmo');
const resetBtn = document.getElementById('reset-light');

const colorInput = document.getElementById('upload-color');
const depthInput = document.getElementById('upload-depth');
const snippetPre = document.getElementById('snippet');
const copyBtn = document.getElementById('copy-snippet');

const PRESETS = {
  rembrandt: { x: -0.42, y: 0.34, z: 0.72, kelvin: 4600, intensity: 1.2, rim: 0.45, ambient: 0.26 },
  golden: { x: 0.56, y: 0.22, z: 0.64, kelvin: 2700, intensity: 1.32, rim: 0.52, ambient: 0.22 },
  cyber: { x: -0.62, y: 0.18, z: 0.58, kelvin: 8600, intensity: 1.18, rim: 0.88, ambient: 0.18 },
  butterfly: { x: 0.0, y: 0.58, z: 0.82, kelvin: 5600, intensity: 1.15, rim: 0.34, ambient: 0.32 },
};

// Sync initial theme with system color-scheme so light/dark automated viewports match immediately
const schemeMql = window.matchMedia('(prefers-color-scheme: light)');
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeBtn.textContent = theme === 'light' ? 'Light' : 'Dark';
}
applyTheme(schemeMql.matches ? 'light' : 'dark');
schemeMql.addEventListener('change', (ev) => {
  applyTheme(ev.matches ? 'light' : 'dark');
});
themeBtn.addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(cur);
});

const samples = createOfflineSamples();
let activeSample = samples[0];
let customColorUrl = '';
let customDepthUrl = '';
let usingFallback = false;

function setPressed(buttons, activeVal, attr) {
  for (const btn of buttons) {
    btn.setAttribute('aria-pressed', String(btn.dataset[attr] === activeVal));
  }
}

function syncNormalPreview() {
  if (normalsPanel.hidden) return;
  const dataUrl = viewer.getNormalDataUrl();
  if (dataUrl) normalsImg.src = dataUrl;
  const st = viewer.getState();
  normalsNote.textContent =
    st.normalMode === 'depth-gradient'
      ? `Sobel gradient normals (${st.depthWidth}x${st.depthHeight}, smoothed 3x3).`
      : `Analytic smooth spherical-cap fallback (${st.depthWidth}x${st.depthHeight}).`;
}

function updateStatusReadout() {
  statusLight.textContent = `light: (${viewer.lightX.toFixed(2)}, ${viewer.lightY.toFixed(2)}, ${viewer.lightZ.toFixed(2)})`;
}

function updateSnippet() {
  const srcLabel = customColorUrl ? './portrait.jpg' : `./assets/${activeSample.id}.jpg`;
  const hasDepthAttr = !usingFallback && (customDepthUrl || !customColorUrl);
  const depthLabel = hasDepthAttr ? `./assets/${activeSample.id}-depth.png` : '';
  const attrs = [
    `src="${srcLabel}"`,
    depthLabel ? `depth-src="${depthLabel}"` : '',
    `light-x="${viewer.lightX.toFixed(2)}"`,
    `light-y="${viewer.lightY.toFixed(2)}"`,
    `light-z="${viewer.lightZ.toFixed(2)}"`,
    `kelvin="${Math.round(viewer.kelvin)}"`,
    `intensity="${viewer.intensity.toFixed(2)}"`,
    `rim="${viewer.rim.toFixed(2)}"`,
    `ambient="${viewer.ambient.toFixed(2)}"`,
    viewer.motion !== 'still' ? `motion="${viewer.motion}"` : '',
    `aspect="${viewer.aspect}"`,
  ].filter(Boolean);
  snippetPre.textContent = `<relight-portrait\n  ${attrs.join('\n  ')}\n></relight-portrait>`;
}

function applySample(sample) {
  activeSample = sample;
  usingFallback = false;
  fallbackToggle.setAttribute('aria-pressed', 'false');
  if (customColorUrl) {
    URL.revokeObjectURL(customColorUrl);
    customColorUrl = '';
  }
  if (customDepthUrl) {
    URL.revokeObjectURL(customDepthUrl);
    customDepthUrl = '';
  }
  viewer.setAttribute('aspect', sample.aspect);
  viewer.setAttribute('depth-src', sample.depthSrc);
  viewer.setAttribute('src', sample.src);
  setPressed([...sceneGroup.querySelectorAll('button')], sample.id, 'sample');
  updateSnippet();
}

for (const sample of samples) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.dataset.sample = sample.id;
  btn.textContent = sample.label;
  btn.setAttribute('aria-pressed', String(sample.id === samples[0].id));
  btn.addEventListener('click', () => applySample(sample));
  sceneGroup.append(btn);
}

presetButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.preset;
    const p = PRESETS[key];
    if (!p) return;
    viewer.kelvin = p.kelvin;
    viewer.intensity = p.intensity;
    viewer.rim = p.rim;
    viewer.ambient = p.ambient;
    viewer.setLightPosition(p.x, p.y, p.z);

    kelvinInput.value = String(p.kelvin);
    kelvinOutput.value = `${p.kelvin} K`;
    intensityInput.value = String(Math.round(p.intensity * 100));
    intensityOutput.value = `${Math.round(p.intensity * 100)}%`;
    rimInput.value = String(Math.round(p.rim * 100));
    rimOutput.value = `${Math.round(p.rim * 100)}%`;
    ambientInput.value = String(Math.round(p.ambient * 100));
    ambientOutput.value = `${Math.round(p.ambient * 100)}%`;
    lightzInput.value = String(Math.round(p.z * 100));
    lightzOutput.value = p.z.toFixed(2);

    setPressed(presetButtons, key, 'preset');
    updateStatusReadout();
    updateSnippet();
  });
});

kelvinInput.addEventListener('input', () => {
  const k = Number(kelvinInput.value);
  viewer.kelvin = k;
  kelvinOutput.value = `${k} K`;
  setPressed(presetButtons, '', 'preset');
  updateSnippet();
});

intensityInput.addEventListener('input', () => {
  const v = Number(intensityInput.value) / 100;
  viewer.intensity = v;
  intensityOutput.value = `${intensityInput.value}%`;
  setPressed(presetButtons, '', 'preset');
  updateSnippet();
});

rimInput.addEventListener('input', () => {
  const v = Number(rimInput.value) / 100;
  viewer.rim = v;
  rimOutput.value = `${rimInput.value}%`;
  setPressed(presetButtons, '', 'preset');
  updateSnippet();
});

ambientInput.addEventListener('input', () => {
  const v = Number(ambientInput.value) / 100;
  viewer.ambient = v;
  ambientOutput.value = `${ambientInput.value}%`;
  setPressed(presetButtons, '', 'preset');
  updateSnippet();
});

lightzInput.addEventListener('input', () => {
  const z = Number(lightzInput.value) / 100;
  viewer.setLightPosition(viewer.lightX, viewer.lightY, z);
  lightzOutput.value = z.toFixed(2);
  setPressed(presetButtons, '', 'preset');
  updateStatusReadout();
  updateSnippet();
});

motionButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.motion;
    viewer.motion = mode;
    setPressed(motionButtons, mode, 'motion');
    updateSnippet();
  });
});

normalsToggle.addEventListener('click', () => {
  const open = normalsPanel.hidden;
  normalsPanel.hidden = !open;
  normalsToggle.setAttribute('aria-pressed', String(open));
  syncNormalPreview();
});

fallbackToggle.addEventListener('click', () => {
  usingFallback = !usingFallback;
  fallbackToggle.setAttribute('aria-pressed', String(usingFallback));
  if (usingFallback) {
    viewer.removeAttribute('depth-src');
    viewer.clearDepthData();
  } else {
    const targetDepth = customDepthUrl || (!customColorUrl ? activeSample.depthSrc : '');
    if (targetDepth) viewer.setAttribute('depth-src', targetDepth);
  }
  updateSnippet();
});

gizmoToggle.addEventListener('click', () => {
  viewer.showGizmo = !viewer.showGizmo;
  gizmoToggle.setAttribute('aria-pressed', String(viewer.showGizmo));
});

resetBtn.addEventListener('click', () => {
  viewer.resetLight();
});

colorInput.addEventListener('change', () => {
  const file = colorInput.files?.[0];
  if (!file) return;
  if (customColorUrl) URL.revokeObjectURL(customColorUrl);
  customColorUrl = URL.createObjectURL(file);
  if (!customDepthUrl) {
    usingFallback = true;
    fallbackToggle.setAttribute('aria-pressed', 'true');
    viewer.removeAttribute('depth-src');
    viewer.clearDepthData();
  }
  viewer.setAttribute('aspect', 'auto');
  viewer.setAttribute('src', customColorUrl);
  setPressed([...sceneGroup.querySelectorAll('button')], '', 'sample');
  updateSnippet();
  colorInput.value = '';
});

depthInput.addEventListener('change', () => {
  const file = depthInput.files?.[0];
  if (!file) return;
  if (customDepthUrl) URL.revokeObjectURL(customDepthUrl);
  customDepthUrl = URL.createObjectURL(file);
  usingFallback = false;
  fallbackToggle.setAttribute('aria-pressed', 'false');
  viewer.setAttribute('depth-src', customDepthUrl);
  updateSnippet();
  depthInput.value = '';
});

copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(snippetPre.textContent || '');
    copyBtn.textContent = 'Copied';
    setTimeout(() => {
      copyBtn.textContent = 'Copy HTML';
    }, 1500);
  } catch {
    copyBtn.textContent = 'Select text above';
  }
});

viewer.addEventListener('relight-ready', (ev) => {
  const d = ev.detail || {};
  const ver = d.renderer === 'webgl' ? `webgl${d.webglVersion || ''}` : d.renderer || 'unknown';
  statusRenderer.textContent = `renderer: ${ver}`;
  statusDims.textContent = `${d.width || 0}x${d.height || 0} · ${d.normalMode || 'normals'}`;
  updateStatusReadout();
  syncNormalPreview();
});

viewer.addEventListener('relight-change', () => {
  setPressed(presetButtons, '', 'preset');
  lightzInput.value = String(Math.round(viewer.lightZ * 100));
  lightzOutput.value = viewer.lightZ.toFixed(2);
  updateStatusReadout();
  updateSnippet();
});

applySample(samples[0]);
