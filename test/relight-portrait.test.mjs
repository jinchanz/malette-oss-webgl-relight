import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_LIGHT,
  MAX_COLOR_DIMENSION,
  MAX_DEPTH_DIMENSION,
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
} from '../src/math.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function unpackNormal(data, idx) {
  return [
    (data[idx] / 255) * 2 - 1,
    (data[idx + 1] / 255) * 2 - 1,
    (data[idx + 2] / 255) * 2 - 1,
    data[idx + 3] / 255,
  ];
}

test('clamp, smoothstep, damp, aspect ratio, and cover UV fit behave deterministically', () => {
  assert.equal(clamp(-4, 0, 10), 0);
  assert.equal(clamp(22, 0, 10), 10);
  assert.equal(clamp(Number.NaN, 2, 5), 2);
  assert.equal(clamp01(0.64), 0.64);
  assert.equal(smoothstep(0, 1, -0.5), 0);
  assert.equal(smoothstep(0, 1, 0.5), 0.5);
  assert.equal(smoothstep(0, 1, 1.5), 1);

  const single = damp(0, 1, 12, 0.1);
  const split = damp(damp(0, 1, 12, 0.05), 1, 12, 0.05);
  assert.ok(Math.abs(single - split) < 1e-12);

  assert.ok(Math.abs(resolveAspectRatio('4:5') - 0.8) < 1e-6);
  assert.ok(Math.abs(resolveAspectRatio('16:10') - 1.6) < 1e-6);
  assert.ok(Math.abs(resolveAspectRatio('auto', 1500, 1000) - 1.5) < 1e-6);

  const wideFit = computeCoverUvTransform(0.8, 1.6);
  assert.equal(wideFit.scaleX, 1);
  assert.ok(Math.abs(wideFit.scaleY - 0.5) < 1e-6);
  assert.ok(Math.abs(wideFit.offsetY - 0.25) < 1e-6);

  const tallFit = computeCoverUvTransform(1.6, 0.8);
  assert.equal(tallFit.scaleY, 1);
  assert.ok(Math.abs(tallFit.scaleX - 0.5) < 1e-6);
  assert.ok(Math.abs(tallFit.offsetX - 0.25) < 1e-6);
});

test('clampDimensions and downsampleDepthField enforce <=2048 color and <=512 depth caps', () => {
  assert.equal(MAX_COLOR_DIMENSION, 2048);
  assert.equal(MAX_DEPTH_DIMENSION, 512);

  const bigColor = clampDimensions(4096, 3072, 16384, MAX_COLOR_DIMENSION);
  assert.equal(bigColor.width, 2048);
  assert.equal(bigColor.height, 1536);
  assert.equal(bigColor.scaled, true);

  const smallColor = clampDimensions(800, 1000, MAX_COLOR_DIMENSION, MAX_COLOR_DIMENSION);
  assert.equal(smallColor.width, 800);
  assert.equal(smallColor.height, 1000);
  assert.equal(smallColor.scaled, false);

  const rawDepth = new Float32Array(1024 * 768);
  rawDepth.fill(0.5);
  rawDepth[0] = Number.NaN;
  rawDepth[1] = 4.2;
  const down = downsampleDepthField(rawDepth, 1024, 768);
  assert.equal(down.width, 512);
  assert.equal(down.height, 384);
  for (const v of down.values) {
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 1);
  }

  assert.throws(() => downsampleDepthField(new Float32Array(10), 16, 16), RangeError);
});

test('kelvinToRgb and computeRimTint map warm-to-cool color temperatures monotonically', () => {
  const temps = [2000, 3000, 4600, 6500, 8500, 11000];
  let prevBlueToRed = -1;
  for (const k of temps) {
    const [r, g, b] = kelvinToRgb(k);
    assert.ok(r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1);
    const ratio = b / Math.max(1e-4, r);
    assert.ok(ratio > prevBlueToRed, `Expected monotonic B/R increase at ${k}K`);
    prevBlueToRed = ratio;

    const rim = computeRimTint(k);
    assert.equal(rim.length, 3);
    for (const ch of rim) assert.ok(ch >= 0 && ch <= 1);
  }

  const warm = kelvinToRgb(2400);
  const daylight = kelvinToRgb(6500);
  const cool = kelvinToRgb(9500);
  assert.equal(warm[0], 1);
  assert.ok(warm[0] > warm[1] && warm[1] > warm[2]);
  assert.ok(daylight[0] > 0.95 && daylight[1] > 0.95 && daylight[2] > 0.95);
  assert.equal(cool[2], 1);
  assert.ok(cool[2] > cool[0]);
});

test('computeLightPosition supports still, orbit, and sweep trajectories', () => {
  const still = computeLightPosition('still', Math.PI * 0.5, -0.4, 0.3, 0.72);
  assert.equal(still.x, -0.4);
  assert.equal(still.y, 0.3);
  assert.equal(still.z, 0.72);

  const orbit0 = computeLightPosition('orbit', 0, 0, 0, 0.72);
  const orbitHalf = computeLightPosition('orbit', Math.PI, 0, 0, 0.72);
  assert.ok(orbit0.x > 0.5 && orbitHalf.x < -0.5);

  const sweep = computeLightPosition('sweep', Math.PI * 0.5, 0, 0.2, DEFAULT_LIGHT.z);
  assert.ok(sweep.x > 0.7);
});

test('reconstructNormalsFromDepth smooths depth gradients into oriented unit normals <=512', () => {
  const w = 640;
  const h = 800;
  const depth = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const dy = (y / (h - 1) - 0.5) / 0.32;
    for (let x = 0; x < w; x++) {
      const dx = (x / (w - 1) - 0.5) / 0.32;
      depth[y * w + x] = Math.exp(-0.5 * (dx * dx + dy * dy));
    }
  }

  const nm = reconstructNormalsFromDepth(depth, w, h, { normalScale: 2.4, smoothPasses: 3 });
  assert.equal(nm.mode, 'depth-gradient');
  assert.ok(nm.width <= MAX_DEPTH_DIMENSION && nm.height <= MAX_DEPTH_DIMENSION);
  assert.equal(nm.height, 512);
  assert.equal(nm.width, 410);

  const cx = Math.floor(nm.width * 0.5);
  const cy = Math.floor(nm.height * 0.5);
  const center = unpackNormal(nm.data, (cy * nm.width + cx) * 4);
  const left = unpackNormal(nm.data, (cy * nm.width + Math.floor(nm.width * 0.34)) * 4);
  const right = unpackNormal(nm.data, (cy * nm.width + Math.floor(nm.width * 0.66)) * 4);
  const top = unpackNormal(nm.data, (Math.floor(nm.height * 0.34) * nm.width + cx) * 4);
  const bottom = unpackNormal(nm.data, (Math.floor(nm.height * 0.66) * nm.width + cx) * 4);

  assert.ok(Math.abs(center[0]) < 0.04 && Math.abs(center[1]) < 0.04 && center[2] > 0.98);
  assert.ok(left[0] < -0.2, `Left slope normal X should point left (<0), got ${left[0]}`);
  assert.ok(right[0] > 0.2, `Right slope normal X should point right (>0), got ${right[0]}`);
  assert.ok(top[1] > 0.2, `Top slope normal Y should point up (>0), got ${top[1]}`);
  assert.ok(bottom[1] < -0.2, `Bottom slope normal Y should point down (<0), got ${bottom[1]}`);
  assert.ok(center[3] > 0.9 && unpackNormal(nm.data, 0)[3] < 0.12);

  for (const sample of [center, left, right, top, bottom]) {
    const len = Math.hypot(sample[0], sample[1], sample[2]);
    assert.ok(Math.abs(len - 1) < 0.025, `Expected unit normal length ~1, got ${len}`);
  }
});

test('createSphericalCapNormals provides smooth C1 analytic fallback normals', () => {
  const cap = createSphericalCapNormals(800, 1000);
  assert.equal(cap.mode, 'spherical-cap');
  assert.ok(cap.width <= MAX_DEPTH_DIMENSION && cap.height <= MAX_DEPTH_DIMENSION);

  const cx = Math.floor(cap.width * 0.5);
  const cy = Math.floor(cap.height * 0.44);
  const center = unpackNormal(cap.data, (cy * cap.width + cx) * 4);
  const left = unpackNormal(cap.data, (cy * cap.width + Math.floor(cap.width * 0.28)) * 4);
  const right = unpackNormal(cap.data, (cy * cap.width + Math.floor(cap.width * 0.72)) * 4);
  const top = unpackNormal(cap.data, (Math.floor(cap.height * 0.24) * cap.width + cx) * 4);
  const corner = unpackNormal(cap.data, 0);

  assert.ok(center[2] > 0.98 && center[3] > 0.9);
  assert.ok(left[0] < -0.25 && right[0] > 0.25 && top[1] > 0.25);
  assert.ok(Math.abs(corner[0]) < 0.02 && Math.abs(corner[1]) < 0.02 && corner[2] > 0.98);

  const step = new Float32Array([0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]);
  const smoothed = smoothDepthField(step, 4, 4, 2);
  assert.ok(smoothed[1] > 0.1 && smoothed[1] < 0.9);
});

test('built bundle stays <15 KB gzipped and imports cleanly in SSR Node environment', async () => {
  const minPath = path.join(ROOT, 'dist', 'relight-portrait.min.js');
  const fullPath = path.join(ROOT, 'dist', 'relight-portrait.js');
  const dtsPath = path.join(ROOT, 'dist', 'relight-portrait.d.ts');
  assert.ok(fs.existsSync(minPath), 'dist/relight-portrait.min.js must exist');
  assert.ok(fs.existsSync(fullPath), 'dist/relight-portrait.js must exist');
  assert.ok(fs.existsSync(dtsPath), 'dist/relight-portrait.d.ts must exist');

  const gzSize = zlib.gzipSync(fs.readFileSync(minPath), { level: 9 }).length;
  assert.ok(gzSize < 15 * 1024, `Expected gzip < 15360 B, got ${gzSize} B`);

  const mod = await import('../dist/relight-portrait.min.js');
  assert.equal(typeof mod.RelightPortraitElement, 'function');
  assert.equal(typeof mod.RelightRenderer, 'function');
  assert.equal(typeof mod.registerRelightPortrait, 'function');
  assert.equal(typeof mod.reconstructNormalsFromDepth, 'function');
  assert.equal(typeof mod.createSphericalCapNormals, 'function');
  assert.equal(typeof mod.kelvinToRgb, 'function');
  assert.equal(mod.registerRelightPortrait(), false);
});

test('MIT metadata, <=5 core src+test files, outbound links, and zero-secret/internal hygiene', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'relight-portrait');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);

  const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  assert.match(license, /^MIT License[\s\S]*Permission is hereby granted/);

  const allFiles = [];
  function walk(relDir) {
    const absDir = path.join(ROOT, relDir);
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.DS_Store') continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(rel);
      else allFiles.push(rel);
    }
  }
  walk('');

  const coreFiles = allFiles.filter((f) => f.startsWith('src/') || f.startsWith('test/')).sort();
  assert.ok(coreFiles.length <= 5, `Expected <=5 files in src/+test/, got ${coreFiles.length}: ${coreFiles.join(', ')}`);
  assert.deepEqual(coreFiles, [
    'src/index.d.ts',
    'src/index.js',
    'src/math.js',
    'test/browser.playwright.mjs',
    'test/relight-portrait.test.mjs',
  ]);

  const host = 'malette' + '.app';
  const relightLink = `https://${host}/relight/`;
  const photo3dLink = `https://${host}/3d-photo/`;
  const linkAllowed = new Set(['README.md', 'SHOW-HN-DRAFT.md', 'demo/index.html']);
  for (const docFile of linkAllowed) {
    const text = fs.readFileSync(path.join(ROOT, docFile), 'utf8');
    assert.ok(text.includes(relightLink), `${docFile} must link to ${relightLink}`);
    assert.ok(text.includes(photo3dLink), `${docFile} must link to ${photo3dLink}`);
  }

  // Construct forbidden patterns dynamically so this test file itself stays 100% free of forbidden literals
  const bannedPatterns = [
    new RegExp('/' + '(?:Users|home)/[A-Za-z0-9._-]+'),
    new RegExp('AK' + 'IA[0-9A-Z]{16}'),
    new RegExp('LT' + 'AI[0-9A-Za-z]{12,}'),
    new RegExp('s' + 'k-[A-Za-z0-9]{20,}'),
    new RegExp('gh' + 'p_[A-Za-z0-9]{20,}'),
    new RegExp('github' + '_pat_[A-Za-z0-9_]{20,}'),
    new RegExp('AI' + 'za[0-9A-Za-z_-]{30,}'),
    new RegExp('-----BEGIN [A-Z ]*' + 'PRIVATE KEY-----'),
    new RegExp('malette' + '\\.art', 'i'),
    new RegExp('muscle' + 'king', 'i'),
    new RegExp('jin' + 'chan', 'i'),
    new RegExp('ab' + 'lula', 'i'),
    new RegExp('aliyun' + 'cs', 'i'),
    new RegExp('oss-' + 'cn-', 'i'),
    new RegExp('oss-' + 'accelerate', 'i'),
    new RegExp('cre' + 'em', 'i'),
    new RegExp('SEO-' + 'OSS-', 'i'),
    new RegExp('autopilot-' + 'backlog', 'i'),
    new RegExp('PORTFOLIO-' + 'STATE', 'i'),
    new RegExp('Anti' + 'gravity', 'i'),
    new RegExp('Carbon' + ' High', 'i'),
  ];

  for (const rel of allFiles) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const pat of bannedPatterns) {
      assert.doesNotMatch(text, pat, `Forbidden pattern ${pat} matched in ${rel}`);
    }
    if (!linkAllowed.has(rel)) {
      assert.ok(!text.includes(host), `External product link must not appear in ${rel}`);
    }
  }
});
