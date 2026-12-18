function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function paintPortraitScene() {
  const w = 480;
  const h = 600;
  const color = makeCanvas(w, h);
  const c = color.getContext('2d');

  // Neutral balanced studio backdrop so real-time 3D relighting drives all directional contrast
  const bg = c.createRadialGradient(w * 0.5, h * 0.42, 40, w * 0.5, h * 0.45, h * 0.72);
  bg.addColorStop(0, '#364156');
  bg.addColorStop(0.65, '#262e3f');
  bg.addColorStop(1, '#1b212e');
  c.fillStyle = bg;
  c.fillRect(0, 0, w, h);

  // Subtle backdrop studio arch
  c.strokeStyle = 'rgba(220, 230, 248, 0.14)';
  c.lineWidth = 2;
  c.beginPath();
  c.arc(w * 0.5, h * 0.39, w * 0.36, 0, Math.PI * 2);
  c.stroke();

  // Shoulders & tailored jacket (even studio albedo)
  const coat = c.createLinearGradient(0, h * 0.58, 0, h);
  coat.addColorStop(0, '#4a5f82');
  coat.addColorStop(1, '#33435e');
  c.fillStyle = coat;
  c.beginPath();
  c.moveTo(w * 0.1, h);
  c.quadraticCurveTo(w * 0.18, h * 0.63, w * 0.5, h * 0.6);
  c.quadraticCurveTo(w * 0.82, h * 0.63, w * 0.9, h);
  c.closePath();
  c.fill();

  // Neck column
  c.fillStyle = '#c99274';
  c.beginPath();
  c.roundRect(w * 0.425, h * 0.46, w * 0.15, h * 0.17, 18);
  c.fill();

  // Hair silhouette behind head
  c.fillStyle = '#2d2624';
  c.beginPath();
  c.ellipse(w * 0.5, h * 0.31, w * 0.21, h * 0.18, 0, 0, Math.PI * 2);
  c.fill();

  // Evenly lit face albedo (symmetric base so shader lighting clearly flips left/right)
  const face = c.createRadialGradient(w * 0.5, h * 0.35, 10, w * 0.5, h * 0.36, w * 0.22);
  face.addColorStop(0, '#e5b293');
  face.addColorStop(0.72, '#d59d7d');
  face.addColorStop(1, '#be8567');
  c.fillStyle = face;
  c.beginPath();
  c.ellipse(w * 0.5, h * 0.36, w * 0.18, h * 0.165, 0, 0, Math.PI * 2);
  c.fill();

  // Subtle facial feature landmarks (brows, eyes, nose bridge hint, lips)
  c.strokeStyle = 'rgba(72, 46, 38, 0.55)';
  c.lineWidth = 3;
  c.lineCap = 'round';
  for (const dir of [-1, 1]) {
    c.beginPath();
    c.moveTo(w * (0.5 + dir * 0.038), h * 0.33);
    c.quadraticCurveTo(w * (0.5 + dir * 0.075), h * 0.318, w * (0.5 + dir * 0.108), h * 0.332);
    c.stroke();

    c.fillStyle = 'rgba(54, 38, 34, 0.68)';
    c.beginPath();
    c.ellipse(w * (0.5 + dir * 0.072), h * 0.352, 9, 5, 0, 0, Math.PI * 2);
    c.fill();
  }

  c.fillStyle = 'rgba(178, 98, 88, 0.55)';
  c.beginPath();
  c.ellipse(w * 0.5, h * 0.442, 22, 8, 0, 0, Math.PI * 2);
  c.fill();

  // Continuous analytic multi-lobe depth map (240x300, white = near, black = far)
  const dw = 240;
  const dh = 300;
  const depth = makeCanvas(dw, dh);
  const dctx = depth.getContext('2d');
  const img = dctx.createImageData(dw, dh);

  for (let y = 0; y < dh; y++) {
    const ny = y / (dh - 1);
    for (let x = 0; x < dw; x++) {
      const nx = x / (dw - 1);

      // Background subtle vignette depth
      let z = 0.08 + 0.05 * (1 - Math.hypot(nx - 0.5, ny - 0.42));

      // Torso / shoulders dome
      if (ny > 0.56) {
        const tx = (nx - 0.5) / 0.42;
        const ty = (ny - 0.86) / 0.32;
        const tr2 = tx * tx + ty * ty;
        if (tr2 < 1) {
          z = Math.max(z, 0.24 + 0.48 * Math.sqrt(1 - tr2));
        }
      }

      // Neck cylinder
      if (ny > 0.44 && ny < 0.66) {
        const kx = (nx - 0.5) / 0.095;
        if (Math.abs(kx) < 1) {
          const wy = 1 - Math.abs((ny - 0.55) / 0.12);
          z = Math.max(z, 0.32 + 0.34 * Math.sqrt(1 - kx * kx) * Math.max(0, wy));
        }
      }

      // Hair volume
      const hx = (nx - 0.5) / 0.225;
      const hy = (ny - 0.315) / 0.19;
      const hr2 = hx * hx + hy * hy;
      if (hr2 < 1) {
        z = Math.max(z, 0.26 + 0.46 * Math.sqrt(1 - hr2));
      }

      // Main cranium / face ellipsoid
      const fx = (nx - 0.5) / 0.188;
      const fy = (ny - 0.36) / 0.172;
      const fr2 = fx * fx + fy * fy;
      if (fr2 < 1) {
        let faceZ = 0.34 + 0.54 * Math.sqrt(1 - fr2);

        // Cheekbones
        for (const dir of [-1, 1]) {
          const cx = (nx - (0.5 + dir * 0.075)) / 0.065;
          const cy = (ny - 0.385) / 0.055;
          faceZ += 0.045 * Math.exp(-0.5 * (cx * cx + cy * cy));
        }

        // Nose bridge & tip
        const noseX = (nx - 0.5) / 0.032;
        const noseY = (ny - 0.392) / 0.058;
        faceZ += 0.095 * Math.exp(-0.5 * (noseX * noseX + noseY * noseY));

        // Chin prominence
        const chinX = (nx - 0.5) / 0.055;
        const chinY = (ny - 0.478) / 0.038;
        faceZ += 0.035 * Math.exp(-0.5 * (chinX * chinX + chinY * chinY));

        z = Math.max(z, Math.min(1, faceZ));
      }

      const byte = Math.max(0, Math.min(255, Math.round(z * 255)));
      const p = (y * dw + x) * 4;
      img.data[p] = byte;
      img.data[p + 1] = byte;
      img.data[p + 2] = byte;
      img.data[p + 3] = 255;
    }
  }
  dctx.putImageData(img, 0, 0);

  return {
    id: 'portrait',
    label: 'Studio Bust',
    aspect: '4:5',
    src: color.toDataURL('image/png'),
    depthSrc: depth.toDataURL('image/png'),
  };
}

function paintAlabasterScene() {
  const w = 480;
  const h = 600;
  const color = makeCanvas(w, h);
  const c = color.getContext('2d');

  // Warm stone architectural alcove
  const stone = c.createLinearGradient(0, 0, 0, h);
  stone.addColorStop(0, '#cfc7bc');
  stone.addColorStop(1, '#a99f93');
  c.fillStyle = stone;
  c.fillRect(0, 0, w, h);

  // Recessed arch niche
  c.fillStyle = '#8b8278';
  c.beginPath();
  c.arc(w * 0.5, h * 0.38, w * 0.31, Math.PI, 0);
  c.lineTo(w * 0.81, h * 0.84);
  c.lineTo(w * 0.19, h * 0.84);
  c.closePath();
  c.fill();

  // Central alabaster sphere + pedestal
  c.fillStyle = '#dfd9cf';
  c.fillRect(w * 0.33, h * 0.62, w * 0.34, h * 0.22);
  c.beginPath();
  c.arc(w * 0.5, h * 0.44, w * 0.21, 0, Math.PI * 2);
  c.fill();

  const dw = 240;
  const dh = 300;
  const depth = makeCanvas(dw, dh);
  const dctx = depth.getContext('2d');
  const img = dctx.createImageData(dw, dh);

  for (let y = 0; y < dh; y++) {
    const ny = y / (dh - 1);
    for (let x = 0; x < dw; x++) {
      const nx = x / (dw - 1);
      // Outer stone wall plane
      let z = 0.42;

      // Recessed arch concavity
      const ax = (nx - 0.5) / 0.31;
      const inArchBody = Math.abs(ax) < 1 && ny >= 0.38 && ny <= 0.84;
      const inArchDome = Math.hypot((nx - 0.5) / 0.31, (ny - 0.38) / (0.31 * 0.8)) < 1 && ny < 0.38;
      if (inArchBody || inArchDome) {
        z = 0.16 + 0.1 * (1 - Math.min(1, Math.abs(ax)));
      }

      // Pedestal cylinder
      if (ny >= 0.62 && ny <= 0.84 && Math.abs(nx - 0.5) < 0.17) {
        const px = (nx - 0.5) / 0.17;
        z = Math.max(z, 0.38 + 0.34 * Math.sqrt(Math.max(0, 1 - px * px)));
      }

      // Central sculptural sphere
      const sx = (nx - 0.5) / 0.21;
      const sy = (ny - 0.44) / (0.21 * 0.8);
      const sr2 = sx * sx + sy * sy;
      if (sr2 < 1) {
        z = Math.max(z, 0.36 + 0.62 * Math.sqrt(1 - sr2));
      }

      const byte = Math.max(0, Math.min(255, Math.round(z * 255)));
      const p = (y * dw + x) * 4;
      img.data[p] = byte;
      img.data[p + 1] = byte;
      img.data[p + 2] = byte;
      img.data[p + 3] = 255;
    }
  }
  dctx.putImageData(img, 0, 0);

  return {
    id: 'alabaster',
    label: 'Alabaster Sphere',
    aspect: '4:5',
    src: color.toDataURL('image/png'),
    depthSrc: depth.toDataURL('image/png'),
  };
}

function paintCeramicScene() {
  const w = 600;
  const h = 480;
  const color = makeCanvas(w, h);
  const c = color.getContext('2d');

  // Olive-slate tabletop & studio wall
  c.fillStyle = '#2d3836';
  c.fillRect(0, 0, w, h * 0.7);
  c.fillStyle = '#3d4742';
  c.fillRect(0, h * 0.7, w, h * 0.3);

  // Terracotta amphora vessel
  c.fillStyle = '#c87d56';
  c.beginPath();
  c.ellipse(w * 0.46, h * 0.56, w * 0.16, h * 0.22, 0, 0, Math.PI * 2);
  c.fill();
  c.fillRect(w * 0.41, h * 0.26, w * 0.1, h * 0.12);

  // Secondary sage ceramic sphere
  c.fillStyle = '#8fa99b';
  c.beginPath();
  c.arc(w * 0.67, h * 0.66, w * 0.1, 0, Math.PI * 2);
  c.fill();

  const dw = 300;
  const dh = 240;
  const depth = makeCanvas(dw, dh);
  const dctx = depth.getContext('2d');
  const img = dctx.createImageData(dw, dh);

  for (let y = 0; y < dh; y++) {
    const ny = y / (dh - 1);
    for (let x = 0; x < dw; x++) {
      const nx = x / (dw - 1);
      let z = ny > 0.7 ? 0.24 + ((ny - 0.7) / 0.3) * 0.36 : 0.12;

      // Vessel body
      const vx = (nx - 0.46) / 0.16;
      const vy = (ny - 0.56) / 0.22;
      const vr2 = vx * vx + vy * vy;
      if (vr2 < 1) {
        z = Math.max(z, 0.35 + 0.52 * Math.sqrt(1 - vr2));
      }
      // Vessel neck
      if (ny >= 0.26 && ny <= 0.39 && Math.abs(nx - 0.46) < 0.05) {
        const kx = (nx - 0.46) / 0.05;
        z = Math.max(z, 0.34 + 0.36 * Math.sqrt(1 - kx * kx));
      }
      // Foreground small sphere
      const sx = (nx - 0.67) / 0.1;
      const sy = (ny - 0.66) / (0.1 * 1.25);
      const sr2 = sx * sx + sy * sy;
      if (sr2 < 1) {
        z = Math.max(z, 0.46 + 0.52 * Math.sqrt(1 - sr2));
      }

      const byte = Math.max(0, Math.min(255, Math.round(z * 255)));
      const p = (y * dw + x) * 4;
      img.data[p] = byte;
      img.data[p + 1] = byte;
      img.data[p + 2] = byte;
      img.data[p + 3] = 255;
    }
  }
  dctx.putImageData(img, 0, 0);

  return {
    id: 'ceramic',
    label: 'Ceramic Still Life',
    aspect: '5:4',
    src: color.toDataURL('image/png'),
    depthSrc: depth.toDataURL('image/png'),
  };
}

export function createOfflineSamples() {
  return [paintPortraitScene(), paintAlabasterScene(), paintCeramicScene()];
}
