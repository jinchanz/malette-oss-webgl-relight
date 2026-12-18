import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startDemoServer } from '../scripts/serve-demo.mjs';

const STEP_TIMEOUT_MS = 15_000;
const TOTAL_TIMEOUT_MS = 60_000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_MODULE) {
    return import(process.env.PLAYWRIGHT_MODULE);
  }
  try {
    return await import('playwright');
  } catch {
    const searchBases = [path.resolve(ROOT, '..'), path.resolve(ROOT, '..', '..')];
    for (const base of searchBases) {
      let entries = [];
      try {
        entries = fs.readdirSync(base, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(base, entry.name, 'node_modules', 'playwright', 'index.mjs');
        if (fs.existsSync(candidate)) {
          return import(pathToFileURL(candidate).href);
        }
      }
    }
    throw new Error('Playwright not found. Install playwright or set PLAYWRIGHT_MODULE.');
  }
}

const { chromium } = await loadPlaywright();
const { server, port } = await startDemoServer(0);
const origin = `http://127.0.0.1:${port}`;
const baseUrl = `${origin}/demo/`;

let browser = null;
let watchdog = null;

async function measureSideLuminance(page) {
  return page.evaluate(() => {
    const el = document.querySelector('#viewer');
    const canvas = el.shadowRoot.querySelector('canvas');
    const w = canvas.width;
    const h = canvas.height;
    const probe = document.createElement('canvas');
    probe.width = w;
    probe.height = h;
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0);

    const sampleBox = (x0Frac, x1Frac, y0Frac, y1Frac) => {
      const x0 = Math.floor(w * x0Frac);
      const y0 = Math.floor(h * y0Frac);
      const bw = Math.max(1, Math.floor(w * (x1Frac - x0Frac)));
      const bh = Math.max(1, Math.floor(h * (y1Frac - y0Frac)));
      const data = ctx.getImageData(x0, y0, bw, bh).data;
      let lumaSum = 0;
      let rSum = 0;
      let bSum = 0;
      const pixels = bw * bh;
      for (let i = 0; i < data.length; i += 4) {
        rSum += data[i];
        bSum += data[i + 2];
        lumaSum += data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722;
      }
      return {
        luma: lumaSum / pixels,
        r: rSum / pixels,
        b: bSum / pixels,
      };
    };

    return {
      left: sampleBox(0.35, 0.44, 0.30, 0.44),
      right: sampleBox(0.56, 0.65, 0.30, 0.44),
      rimRight: sampleBox(0.64, 0.68, 0.32, 0.44),
      shadowSide: sampleBox(0.54, 0.61, 0.34, 0.44),
    };
  });
}

async function dragKeyLight(page, toXFrac, toYFrac) {
  const box = await page.locator('#viewer').boundingBox();
  assert.ok(box && box.width > 40 && box.height > 40, 'Viewer bounding box must be visible');
  const startX = box.x + box.width * 0.5;
  const startY = box.y + box.height * 0.45;
  const endX = box.x + box.width * toXFrac;
  const endY = box.y + box.height * toYFrac;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 6 });
  await page.mouse.up();
}

async function verifyViewportAndTheme(viewport, colorScheme, runExtendedLifecycleChecks) {
  const context = await browser.newContext({ viewport, colorScheme });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_TIMEOUT_MS);

  const consoleErrors = [];
  const externalRequests = [];
  const httpFailures = [];

  page.on('pageerror', (err) => consoleErrors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('response', (res) => {
    if (res.status() >= 400) httpFailures.push(`${res.status()} ${res.url()}`);
  });

  await page.route('**/*', (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.startsWith(origin) || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
      return route.continue();
    }
    externalRequests.push(reqUrl);
    return route.abort();
  });

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT_MS });

  await page.waitForFunction(
    () => {
      const el = document.querySelector('#viewer');
      const st = el?.getState?.();
      return Boolean(st && st.hasImage && st.renderer === 'webgl');
    },
    null,
    { timeout: STEP_TIMEOUT_MS },
  );

  // Verify initial theme matches emulated prefers-color-scheme and theme toggle works cleanly
  const initialTheme = await page.locator('html').getAttribute('data-theme');
  assert.equal(initialTheme, colorScheme);
  await page.click('#theme-toggle');
  assert.notEqual(await page.locator('html').getAttribute('data-theme'), colorScheme);
  await page.click('#theme-toggle');
  assert.equal(await page.locator('html').getAttribute('data-theme'), colorScheme);

  // Verify zero horizontal overflow
  const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflowPx <= 0, `Viewport ${viewport.width}x${viewport.height} (${colorScheme}) overflowed by ${overflowPx}px`);

  // Verify WebGL active, depth-gradient normals active, and 0 idle RAF in default 'still' mode
  const initSt = await page.evaluate(() => document.querySelector('#viewer').getState());
  assert.equal(initSt.renderer, 'webgl');
  assert.ok(initSt.webglVersion >= 1);
  assert.equal(initSt.hasDepth, true);
  assert.equal(initSt.normalMode, 'depth-gradient');
  assert.equal(initSt.rafActive, false);

  // Drag key light to LEFT and wait for exponential damping to settle
  await dragKeyLight(page, 0.12, 0.42);
  await page.waitForFunction(
    () => {
      const st = document.querySelector('#viewer').getState();
      return st.lightX < -0.65 && !st.rafActive;
    },
    null,
    { timeout: STEP_TIMEOUT_MS },
  );
  const leftLit = await measureSideLuminance(page);
  assert.ok(
    leftLit.left.luma - leftLit.right.luma > 16,
    `Expected left cheek brighter when dragged left: left=${leftLit.left.luma.toFixed(1)}, right=${leftLit.right.luma.toFixed(1)}`,
  );

  // Drag key light to RIGHT and verify directional pixel brightness flips
  await dragKeyLight(page, 0.88, 0.42);
  await page.waitForFunction(
    () => {
      const st = document.querySelector('#viewer').getState();
      return st.lightX > 0.65 && !st.rafActive;
    },
    null,
    { timeout: STEP_TIMEOUT_MS },
  );
  const rightLit = await measureSideLuminance(page);
  assert.ok(
    rightLit.right.luma - rightLit.left.luma > 16,
    `Expected right cheek brighter when dragged right: right=${rightLit.right.luma.toFixed(1)}, left=${rightLit.left.luma.toFixed(1)}`,
  );

  if (runExtendedLifecycleChecks) {
    // 0. Studio preset click immediately updates #snippet and #status-light with target coordinates
    await page.click('button[data-preset="golden"]');
    const goldenUi = await page.evaluate(() => ({
      snippet: document.querySelector('#snippet').textContent,
      status: document.querySelector('#status-light').textContent,
      zSlider: document.querySelector('#lightz-input').value,
    }));
    assert.match(goldenUi.snippet, /light-x="0\.56"/);
    assert.match(goldenUi.status, /\(0\.56, 0\.22, 0\.64\)/);
    assert.equal(goldenUi.zSlider, '64');

    // 1. Kelvin warm (2200K) vs cool (9200K) color temperature shift
    await page.evaluate(() => {
      const el = document.querySelector('#viewer');
      el.kelvin = 2200;
    });
    const warmSample = await measureSideLuminance(page);
    await page.evaluate(() => {
      const el = document.querySelector('#viewer');
      el.kelvin = 9200;
    });
    const coolSample = await measureSideLuminance(page);
    const warmRB = warmSample.right.r / Math.max(1, warmSample.right.b);
    const coolRB = coolSample.right.r / Math.max(1, coolSample.right.b);
    assert.ok(warmRB > coolRB * 1.35, `Expected warm R/B (${warmRB.toFixed(2)}) > cool R/B (${coolRB.toFixed(2)})`);

    // 2. Rim light & Ambient fill responsiveness
    await page.evaluate(() => {
      const el = document.querySelector('#viewer');
      el.kelvin = 4800;
      el.setLightPosition(-0.85, 0.25, 0.65, true);
      el.rim = 0;
      el.ambient = 0.08;
    });
    const lowRimAmb = await measureSideLuminance(page);
    await page.evaluate(() => {
      const el = document.querySelector('#viewer');
      el.rim = 1.35;
      el.ambient = 0.68;
    });
    const highRimAmb = await measureSideLuminance(page);
    assert.ok(highRimAmb.rimRight.luma > lowRimAmb.rimRight.luma + 15, 'Rim light must brighten opposite grazing contour');
    assert.ok(highRimAmb.shadowSide.luma > lowRimAmb.shadowSide.luma + 25, 'Ambient fill must raise darkroom shadow floor');

    // 3. Normal map inspector & analytic spherical-cap fallback when depth-src is removed
    await page.click('#toggle-normals');
    assert.equal(await page.evaluate(() => !document.querySelector('#normal-inspector').hidden), true);
    const normalSrc = await page.locator('#normal-preview-img').getAttribute('src');
    assert.ok(normalSrc && normalSrc.startsWith('data:image/png;base64,'));

    await page.click('#toggle-fallback');
    await page.waitForFunction(
      () => {
        const st = document.querySelector('#viewer').getState();
        return st.hasDepth === false && st.normalMode === 'spherical-cap';
      },
      null,
      { timeout: STEP_TIMEOUT_MS },
    );
    await page.evaluate(() => document.querySelector('#viewer').setLightPosition(0.8, 0.2, 0.7, true));
    const capRight = await measureSideLuminance(page);
    assert.ok(capRight.right.luma > capRight.left.luma + 12, 'Spherical-cap fallback must preserve directional relighting');

    // 4. Safety texture dimension caps (color <= 2048, depth <= 512)
    const capCheck = await page.evaluate(async () => {
      const bigColor = document.createElement('canvas');
      bigColor.width = 2560;
      bigColor.height = 1920;
      const cctx = bigColor.getContext('2d');
      cctx.fillStyle = '#c89b7b';
      cctx.fillRect(0, 0, 2560, 1920);
      const colorBlob = await new Promise((r) => bigColor.toBlob(r, 'image/jpeg', 0.8));
      const colorUrl = URL.createObjectURL(colorBlob);

      const bigDepth = new Float32Array(768 * 640);
      bigDepth.fill(0.6);

      const el = document.querySelector('#viewer');
      const ready = new Promise((resolve) => el.addEventListener('relight-ready', (e) => resolve(e.detail), { once: true }));
      el.setDepthData(bigDepth, 768, 640);
      const fullCapDepthW = el.getState().depthWidth;
      el.setDepthData(bigDepth, 768, 640, { maxDimension: 128 });
      const customCapDepthW = el.getState().depthWidth;
      el.src = colorUrl;
      await ready;
      URL.revokeObjectURL(colorUrl);
      return { state: el.getState(), fullCapDepthW, customCapDepthW };
    });
    assert.equal(capCheck.state.naturalWidth, 2560);
    assert.equal(capCheck.state.textureWidth, 2048);
    assert.equal(capCheck.state.textureHeight, 1536);
    assert.equal(capCheck.fullCapDepthW, 512);
    assert.equal(capCheck.customCapDepthW, 128);
    assert.ok(capCheck.state.depthHeight <= 512);

    // 5. Idle orbit RAF -> prefers-reduced-motion: reduce pause -> IntersectionObserver offscreen pause
    await page.click('button[data-sample="alabaster"]');
    await page.click('button[data-motion="orbit"]');
    await page.waitForFunction(() => document.querySelector('#viewer').getState().rafActive === true);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => {
      const st = document.querySelector('#viewer').getState();
      return st.reducedMotion === true && st.rafActive === false;
    });

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => document.querySelector('#viewer').getState().rafActive === true);

    await page.evaluate(() => {
      document.body.style.paddingTop = '3200px';
      window.scrollTo(0, 0);
    });
    await page.waitForFunction(() => {
      const st = document.querySelector('#viewer').getState();
      return st.offscreenPaused === true && st.rafActive === false;
    });
    await page.evaluate(() => {
      document.body.style.paddingTop = '';
    });
    await page.waitForFunction(() => document.querySelector('#viewer').getState().offscreenPaused === false);

    // 6. WebGL context loss & restoration + DOM detach/re-attach + Canvas 2D fallback
    const hasLoseExt = await page.evaluate(() => {
      const canvas = document.querySelector('#viewer').shadowRoot.querySelector('canvas');
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      const ext = gl?.getExtension('WEBGL_lose_context');
      if (!ext) return false;
      window.__rpLoseExt = ext;
      ext.loseContext();
      return true;
    });
    if (hasLoseExt) {
      await page.waitForFunction(() => {
        const st = document.querySelector('#viewer').getState();
        return st.contextLost === true && st.rafActive === false;
      });
      await page.evaluate(() => {
        window.__rpLoseExt.restoreContext();
        delete window.__rpLoseExt;
      });
      await page.waitForFunction(() => {
        const st = document.querySelector('#viewer').getState();
        return st.contextLost === false && st.renderer === 'webgl';
      });
    }

    const reattachState = await page.evaluate(async () => {
      const el = document.querySelector('#viewer');
      // Verify lightX setter works even when matching initial attribute value, and DOM move preserves dragged light
      el.setLightPosition(0.72, -0.18, 0.66, true);
      el.lightX = -0.42;
      const restoredToAttr = el.lightX;
      el.setLightPosition(0.61, 0.15, 0.7, true);

      const parent = el.parentElement;
      el.remove();
      // Mutate src while disconnected and verify connectedCallback reloads the new image
      const c = document.createElement('canvas');
      c.width = 96;
      c.height = 120;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#d4a182';
      ctx.fillRect(0, 0, 96, 120);
      el.src = c.toDataURL('image/png');
      const ready = new Promise((r) => el.addEventListener('relight-ready', () => r(true), { once: true }));
      parent.append(el);
      await ready;
      return { restoredToAttr, afterMoveX: el.lightX, st: el.getState() };
    });
    assert.equal(reattachState.restoredToAttr, -0.42);
    assert.equal(reattachState.afterMoveX, 0.61);
    assert.equal(reattachState.st.naturalWidth, 96);
    assert.equal(reattachState.st.hasImage, true);

    // Canvas 2D fallback check
    await page.evaluate(() => {
      const el = document.querySelector('#viewer');
      el.motion = 'still';
      el.rim = 0.35;
      el.ambient = 0.26;
      el.setAttribute('renderer-2d', '');
      el.setLightPosition(-0.8, 0.2, 0.65, true);
    });
    const fallback2dState = await page.evaluate(() => document.querySelector('#viewer').getState());
    assert.equal(fallback2dState.renderer, '2d');
    const fallback2dLuma = await measureSideLuminance(page);
    assert.ok(fallback2dLuma.left.luma > fallback2dLuma.right.luma + 10, 'Canvas 2D fallback must shift directional light');

    // 7. Verify production minified dist/relight-portrait.min.js mounts cleanly on same origin
    const distPage = await context.newPage();
    distPage.setDefaultTimeout(STEP_TIMEOUT_MS);
    distPage.on('pageerror', (err) => consoleErrors.push(String(err)));
    distPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    await distPage.route(`${origin}/__min_bundle__.html`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><link rel="icon" href="data:,"><script type="module" src="/dist/relight-portrait.min.js"></script><relight-portrait id="min-el" preserve-drawing-buffer style="width:240px;height:300px"></relight-portrait>`,
      }),
    );
    await distPage.goto(`${origin}/__min_bundle__.html`, { waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT_MS });
    await distPage.waitForFunction(() => Boolean(customElements.get('relight-portrait')));
    const minRenderer = await distPage.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 80;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#cc9977';
      ctx.fillRect(0, 0, 64, 80);
      const el = document.querySelector('#min-el');
      const p = new Promise((r) => el.addEventListener('relight-ready', () => r(el.getState()), { once: true }));
      el.src = c.toDataURL('image/png');
      return p;
    });
    assert.equal(minRenderer.renderer, 'webgl');
    await distPage.close();
  }

  assert.deepEqual(consoleErrors, [], `Unexpected console/page errors: ${consoleErrors.join('; ')}`);
  assert.deepEqual(httpFailures, [], `Unexpected HTTP >=400 responses: ${httpFailures.join('; ')}`);
  assert.deepEqual(externalRequests, [], `Demo made external network requests: ${externalRequests.join(', ')}`);

  await context.close();
  console.log(`PASS ${viewport.width}x${viewport.height} (${colorScheme})`);
}

try {
  const launchOpts = {
    headless: true,
    timeout: STEP_TIMEOUT_MS,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
  };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  } else if (process.env.PLAYWRIGHT_CHANNEL) {
    launchOpts.channel = process.env.PLAYWRIGHT_CHANNEL;
  } else if (!fs.existsSync(chromium.executablePath())) {
    launchOpts.channel = 'chrome';
  }
  browser = await chromium.launch(launchOpts);

  const deadline = new Promise((_, reject) => {
    watchdog = setTimeout(() => reject(new Error('Playwright suite exceeded 60s bound')), TOTAL_TIMEOUT_MS);
  });

  await Promise.race([
    (async () => {
      await verifyViewportAndTheme({ width: 1440, height: 900 }, 'dark', true);
      await verifyViewportAndTheme({ width: 1440, height: 900 }, 'light', false);
      await verifyViewportAndTheme({ width: 390, height: 844 }, 'dark', false);
      await verifyViewportAndTheme({ width: 390, height: 844 }, 'light', false);
    })(),
    deadline,
  ]);

  console.log('Playwright offline WebGL relight suite PASS (1440x900 & 390x844 x light/dark, 0 external requests)');
} finally {
  clearTimeout(watchdog);
  await browser?.close().catch(() => {});
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}
