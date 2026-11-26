import * as THREE from 'three';

export interface ProceduralTextureSet {
  asphaltMap: THREE.CanvasTexture;
  asphaltNormal: THREE.CanvasTexture;
  asphaltOrm: THREE.CanvasTexture;
  puddleMask: THREE.CanvasTexture;
  brickMap: THREE.CanvasTexture;
  brickNormal: THREE.CanvasTexture;
  brickOrm: THREE.CanvasTexture;
  woodMap: THREE.CanvasTexture;
  woodNormal: THREE.CanvasTexture;
  woodOrm: THREE.CanvasTexture;
  plasterMap: THREE.CanvasTexture;
  plasterNormal: THREE.CanvasTexture;
  plasterOrm: THREE.CanvasTexture;
  tileMap: THREE.CanvasTexture;
  tileNormal: THREE.CanvasTexture;
  cardboardMap: THREE.CanvasTexture;
  fakeAoMap: THREE.CanvasTexture;
  litWindowMap: THREE.CanvasTexture;
  cafeSignMap: THREE.CanvasTexture;
  plaque14Map: THREE.CanvasTexture;
  dispose(): void;
}

interface PuddleBlob {
  x: number;
  z: number;
  rx: number;
  rz: number;
  strength: number;
}

/**
 * Curated post-rain puddle layout across the 28m x 28m plaza (-14..14 in X and Z).
 * Aligned with streetlamps, the dry fountain, the glowing Apt #3 facade, and the closed café
 * so planar reflections land cleanly on the wet asphalt and footstep surfaces match visually.
 */
const PLAZA_PUDDLES: readonly PuddleBlob[] = [
  // Broad ring/pool around the dry fountain (0, 2)
  { x: 0.4, z: 2.2, rx: 3.8, rz: 3.4, strength: 0.96 },
  { x: -2.4, z: 3.4, rx: 2.3, rz: 1.9, strength: 0.85 },
  // Reflective puddle in front of Building #14 so lit 2nd-floor Apt #3 window mirrors below
  { x: -0.6, z: -6.4, rx: 3.6, rz: 2.5, strength: 0.98 },
  // Under the 4 sodium streetlamps
  { x: -6.2, z: 6.1, rx: 2.7, rz: 2.3, strength: 0.92 },
  { x: 6.1, z: 6.3, rx: 2.6, rz: 2.2, strength: 0.90 },
  { x: -6.4, z: -5.2, rx: 2.8, rz: 2.3, strength: 0.92 },
  { x: 6.2, z: -5.4, rx: 2.5, rz: 2.2, strength: 0.88 },
  // Near Sidewalk Café awning/fridge glow
  { x: -8.8, z: -1.8, rx: 2.4, rz: 2.9, strength: 0.92 },
  // Near delivery scooter / spawn foreground
  { x: 2.2, z: 8.6, rx: 2.5, rz: 2.0, strength: 0.86 },
];

function hash2(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function tileableValueNoise(x: number, y: number, period: number, seed: number): number {
  const gx = x * period;
  const gy = y * period;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const x0 = ((ix % period) + period) % period;
  const y0 = ((iy % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;

  const v00 = hash2(x0, y0, seed);
  const v10 = hash2(x1, y0, seed);
  const v01 = hash2(x0, y1, seed);
  const v11 = hash2(x1, y1, seed);

  const a = v00 + (v10 - v00) * ux;
  const b = v01 + (v11 - v01) * ux;
  return a + (b - a) * uy;
}

function tileableFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let value = 0;
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  for (let i = 0; i < octaves; i++) {
    value += tileableValueNoise(u, v, period, seed + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return value / norm;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Analytic puddle depth lookup in world coordinates (matching the rasterized puddleMask).
 * Used by WorldBuilder.getSurfaceAt() so footsteps splash in the exact visible puddles.
 */
export function getPuddleDepthAt(worldX: number, worldZ: number): number {
  if (worldX < -14 || worldX > 14 || worldZ < -14 || worldZ > 14) {
    return 0;
  }
  const u = (worldX + 14) / 28;
  const v = (worldZ + 14) / 28;
  const warp =
    (tileableFbm(u, v, 5, 3, 701) - 0.5) * 0.42 +
    (tileableFbm(u, v, 13, 2, 739) - 0.5) * 0.16;

  let maxPool = 0;
  for (let i = 0; i < PLAZA_PUDDLES.length; i++) {
    const p = PLAZA_PUDDLES[i];
    const dx = (worldX - p.x) / p.rx;
    const dz = (worldZ - p.z) / p.rz;
    const d = Math.sqrt(dx * dx + dz * dz) + warp;
    const pool = (1 - smoothstep(0.45, 1.08, d)) * p.strength;
    if (pool > maxPool) maxPool = pool;
  }

  // Subtle natural low spots across the plaza
  const microPools = smoothstep(0.62, 0.84, tileableFbm(u, v, 6, 3, 913)) * 0.65;
  return clamp01(Math.max(maxPool, microPools));
}

function createCanvasRect(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for procedural textures');
  }
  return [canvas, ctx];
}

function createCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  return createCanvasRect(size, size);
}

function heightToNormalCanvas(height: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const [canvas, ctx] = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      const tl = height[ym * size + xm];
      const t = height[ym * size + x];
      const tr = height[ym * size + xp];
      const l = height[y * size + xm];
      const r = height[y * size + xp];
      const bl = height[yp * size + xm];
      const b = height[yp * size + x];
      const br = height[yp * size + xp];

      // OpenGL NormalGL convention (+X right, +Y up, +Z out)
      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);

      let nx = -dx * strength;
      let ny = dy * strength;
      let nz = 1.0;
      const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  options: {
    srgb: boolean;
    repeatX?: number;
    repeatY?: number;
    clamp?: boolean;
    anisotropy?: number;
  }
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = options.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = options.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = options.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  if (options.repeatX !== undefined && options.repeatY !== undefined) {
    tex.repeat.set(options.repeatX, options.repeatY);
  }
  if (options.anisotropy !== undefined) {
    tex.anisotropy = options.anisotropy;
  }
  tex.needsUpdate = true;
  return tex;
}

function generateAsphalt(size: number, aniso: number) {
  const [albedoCanvas, aCtx] = createCanvas(size);
  const [ormCanvas, oCtx] = createCanvas(size);
  const aImg = aCtx.createImageData(size, size);
  const oImg = oCtx.createImageData(size, size);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = tileableFbm(u, v, 4, 3, 11);
      const grain = tileableValueNoise(u, v, 64, 29);
      const fine = hash2(x, y, 47);
      const crackNoise = Math.abs(tileableFbm(u, v, 8, 3, 73) - 0.5);
      const crack = 1.0 - smoothstep(0.0, 0.032, crackNoise);

      const h = clamp01(0.45 + (macro - 0.5) * 0.25 + (grain - 0.5) * 0.22 + (fine - 0.5) * 0.14 - crack * 0.35);
      height[y * size + x] = h;

      // Dark charcoal asphalt with subtle blue-warm aggregate variation
      const base = 36 + macro * 24 + (grain - 0.5) * 18 + (fine - 0.5) * 12 - crack * 20;
      const r = clamp01((base + 1) / 255) * 255;
      const g = clamp01((base + 2) / 255) * 255;
      const b = clamp01((base + 5) / 255) * 255;

      const idx = (y * size + x) * 4;
      aImg.data[idx] = r;
      aImg.data[idx + 1] = g;
      aImg.data[idx + 2] = b;
      aImg.data[idx + 3] = 255;

      // ORM: R=AO, G=Roughness (dry asphalt ~0.78..0.92), B=Metalness (0)
      const ao = clamp01(0.75 + h * 0.25 - crack * 0.35);
      const rough = clamp01(0.76 + (1 - grain) * 0.14 + crack * 0.08);
      oImg.data[idx] = Math.round(ao * 255);
      oImg.data[idx + 1] = Math.round(rough * 255);
      oImg.data[idx + 2] = 0;
      oImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  oCtx.putImageData(oImg, 0, 0);
  const normalCanvas = heightToNormalCanvas(height, size, 2.4);

  return {
    asphaltMap: finalizeTexture(albedoCanvas, { srgb: true, repeatX: 7, repeatY: 7, anisotropy: aniso }),
    asphaltNormal: finalizeTexture(normalCanvas, { srgb: false, repeatX: 7, repeatY: 7, anisotropy: aniso }),
    asphaltOrm: finalizeTexture(ormCanvas, { srgb: false, repeatX: 7, repeatY: 7, anisotropy: aniso }),
  };
}

function generatePuddleMask(size: number, aniso: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size);
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    // PlaneGeometry rotated -PI/2 maps UV.y=1 -> -Z, UV.y=0 -> +Z;
    // WetAsphaltShader samples puddleMask directly with world XZ -> (x+14)/28, (z+14)/28,
    // and CanvasTexture flipY is true by default, so row y=0 is v=1 in WebGL!
    const worldZ = (1 - (y + 0.5) / size) * 28 - 14;
    const v = (worldZ + 14) / 28;
    for (let x = 0; x < size; x++) {
      const worldX = ((x + 0.5) / size) * 28 - 14;
      const u = (worldX + 14) / 28;

      const puddle = getPuddleDepthAt(worldX, worldZ);
      const microCavity = clamp01(0.30 + tileableFbm(u, v, 16, 3, 521) * 0.70);

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(puddle * 255);
      img.data[idx + 1] = Math.round(microCavity * 255);
      img.data[idx + 2] = 0;
      img.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return finalizeTexture(canvas, { srgb: false, clamp: true, anisotropy: aniso });
}

function generateBrick(size: number, aniso: number) {
  const [albedoCanvas, aCtx] = createCanvas(size);
  const [ormCanvas, oCtx] = createCanvas(size);
  const aImg = aCtx.createImageData(size, size);
  const oImg = oCtx.createImageData(size, size);
  const height = new Float32Array(size * size);

  const rows = 12;
  const cols = 6;
  const mortarX = 0.045;
  const mortarY = 0.085;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const rowF = v * rows;
    const row = Math.floor(rowF);
    const localV = rowF - row;
    const offset = (row % 2) * 0.5;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const colF = u * cols + offset;
      const col = Math.floor(colF);
      const localU = colF - col;

      const inMortar =
        localU < mortarX ||
        localU > 1 - mortarX ||
        localV < mortarY ||
        localV > 1 - mortarY;

      const brickSeed = hash2(col % cols, row % rows, 211);
      const grime = tileableFbm(u, v, 4, 3, 223);
      const grain = tileableValueNoise(u, v, 32, 239);

      let h: number;
      let r: number;
      let g: number;
      let b: number;
      let rough: number;
      let ao: number;

      if (inMortar) {
        h = 0.22 + grain * 0.12;
        const m = 58 + grime * 22;
        r = m;
        g = m - 2;
        b = m - 6;
        rough = 0.94;
        ao = 0.55;
      } else {
        const edgeDist = Math.min(localU - mortarX, 1 - mortarX - localU, localV - mortarY, 1 - mortarY - localV);
        const bevel = smoothstep(0.0, 0.05, edgeDist);
        h = 0.55 + bevel * 0.3 + (grain - 0.5) * 0.14;
        // Weathered Cairo terracotta / dusty ochre-brick tones
        const tone = 0.72 + brickSeed * 0.36 - grime * 0.22;
        r = clamp01((108 * tone + grain * 14) / 255) * 255;
        g = clamp01((72 * tone + grain * 10) / 255) * 255;
        b = clamp01((56 * tone + grain * 8) / 255) * 255;
        rough = clamp01(0.76 + (1 - grain) * 0.16);
        ao = clamp01(0.74 + bevel * 0.24 - grime * 0.15);
      }

      height[y * size + x] = h;
      const idx = (y * size + x) * 4;
      aImg.data[idx] = r;
      aImg.data[idx + 1] = g;
      aImg.data[idx + 2] = b;
      aImg.data[idx + 3] = 255;

      oImg.data[idx] = Math.round(ao * 255);
      oImg.data[idx + 1] = Math.round(rough * 255);
      oImg.data[idx + 2] = 0;
      oImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  oCtx.putImageData(oImg, 0, 0);
  const normalCanvas = heightToNormalCanvas(height, size, 2.2);

  return {
    brickMap: finalizeTexture(albedoCanvas, { srgb: true, repeatX: 2, repeatY: 2, anisotropy: aniso }),
    brickNormal: finalizeTexture(normalCanvas, { srgb: false, repeatX: 2, repeatY: 2, anisotropy: aniso }),
    brickOrm: finalizeTexture(ormCanvas, { srgb: false, repeatX: 2, repeatY: 2, anisotropy: aniso }),
  };
}

function generateWood(size: number, aniso: number) {
  const [albedoCanvas, aCtx] = createCanvas(size);
  const [ormCanvas, oCtx] = createCanvas(size);
  const aImg = aCtx.createImageData(size, size);
  const oImg = oCtx.createImageData(size, size);
  const height = new Float32Array(size * size);

  const planks = 6;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const plankF = v * planks;
    const plankIdx = Math.floor(plankF);
    const localV = plankF - plankIdx;
    const plankTone = 0.82 + hash2(plankIdx, 7, 307) * 0.32;
    const seam = localV < 0.035 || localV > 0.965;

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const warp = tileableFbm(u, v, 4, 3, 313) * 0.35;
      const ring = Math.sin((localV * 14 + warp * 9) * Math.PI) * 0.5 + 0.5;
      const streak = tileableValueNoise(u, v * 0.25, 24, 331);
      const wear = tileableFbm(u, v, 6, 2, 349);

      const h = seam ? 0.15 : clamp01(0.55 + ring * 0.18 + (streak - 0.5) * 0.14);
      height[y * size + x] = h;

      const factor = seam ? 0.32 : plankTone * (0.76 + ring * 0.24) * (0.88 + wear * 0.18);
      const r = clamp01((108 * factor) / 255) * 255;
      const g = clamp01((73 * factor) / 255) * 255;
      const b = clamp01((46 * factor) / 255) * 255;

      const idx = (y * size + x) * 4;
      aImg.data[idx] = r;
      aImg.data[idx + 1] = g;
      aImg.data[idx + 2] = b;
      aImg.data[idx + 3] = 255;

      const ao = seam ? 0.42 : clamp01(0.8 + ring * 0.16);
      const rough = seam ? 0.95 : clamp01(0.52 + (1 - ring) * 0.22 + wear * 0.12);
      oImg.data[idx] = Math.round(ao * 255);
      oImg.data[idx + 1] = Math.round(rough * 255);
      oImg.data[idx + 2] = 0;
      oImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  oCtx.putImageData(oImg, 0, 0);
  const normalCanvas = heightToNormalCanvas(height, size, 1.8);

  return {
    woodMap: finalizeTexture(albedoCanvas, { srgb: true, repeatX: 2, repeatY: 2, anisotropy: aniso }),
    woodNormal: finalizeTexture(normalCanvas, { srgb: false, repeatX: 2, repeatY: 2, anisotropy: aniso }),
    woodOrm: finalizeTexture(ormCanvas, { srgb: false, repeatX: 2, repeatY: 2, anisotropy: aniso }),
  };
}

function generatePlaster(size: number, aniso: number) {
  const [albedoCanvas, aCtx] = createCanvas(size);
  const [ormCanvas, oCtx] = createCanvas(size);
  const aImg = aCtx.createImageData(size, size);
  const oImg = oCtx.createImageData(size, size);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const stain = tileableFbm(u, v, 3, 4, 401);
      const trowel = tileableFbm(u, v, 10, 3, 419);
      const fine = hash2(x, y, 433);
      // Slight damp darkening near bottom of wall
      const damp = smoothstep(0.0, 0.35, 1 - v) * 0.14;

      const h = clamp01(0.5 + (trowel - 0.5) * 0.26 + (fine - 0.5) * 0.08);
      height[y * size + x] = h;

      // Warm aged cream/sand plaster
      const lum = clamp01(0.76 + (stain - 0.5) * 0.18 + (trowel - 0.5) * 0.08 - damp);
      const idx = (y * size + x) * 4;
      aImg.data[idx] = Math.round(clamp01(lum * 0.88) * 255);
      aImg.data[idx + 1] = Math.round(clamp01(lum * 0.82) * 255);
      aImg.data[idx + 2] = Math.round(clamp01(lum * 0.72) * 255);
      aImg.data[idx + 3] = 255;

      const ao = clamp01(0.84 + (trowel - 0.5) * 0.18 - damp * 0.4);
      const rough = clamp01(0.82 + (1 - trowel) * 0.14);
      oImg.data[idx] = Math.round(ao * 255);
      oImg.data[idx + 1] = Math.round(rough * 255);
      oImg.data[idx + 2] = 0;
      oImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  oCtx.putImageData(oImg, 0, 0);
  const normalCanvas = heightToNormalCanvas(height, size, 1.3);

  return {
    plasterMap: finalizeTexture(albedoCanvas, { srgb: true, repeatX: 2, repeatY: 2, anisotropy: aniso }),
    plasterNormal: finalizeTexture(normalCanvas, { srgb: false, repeatX: 2, repeatY: 2, anisotropy: aniso }),
    plasterOrm: finalizeTexture(ormCanvas, { srgb: false, repeatX: 2, repeatY: 2, anisotropy: aniso }),
  };
}

function generateTile(size: number, aniso: number) {
  const [albedoCanvas, aCtx] = createCanvas(size);
  const aImg = aCtx.createImageData(size, size);
  const height = new Float32Array(size * size);

  const grid = 6;
  const grout = 0.04;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const ty = Math.floor(v * grid);
    const lv = v * grid - ty;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const tx = Math.floor(u * grid);
      const lu = u * grid - tx;

      const isGrout = lu < grout || lu > 1 - grout || lv < grout || lv > 1 - grout;
      const checker = (tx + ty) % 2 === 0;
      const fleck = tileableValueNoise(u, v, 48, 509);
      const wear = tileableFbm(u, v, 5, 3, 523);

      let r: number;
      let g: number;
      let b: number;
      let h: number;

      if (isGrout) {
        r = 52;
        g = 52;
        b = 50;
        h = 0.2;
      } else {
        // Classic vintage Cairo terrazzo/checker hallway tile
        const base = checker ? 132 : 96;
        const delta = (fleck - 0.5) * 20 - (wear - 0.5) * 16;
        r = clamp01((base + delta + 4) / 255) * 255;
        g = clamp01((base + delta + 1) / 255) * 255;
        b = clamp01((base + delta - 5) / 255) * 255;
        h = 0.72 + (fleck - 0.5) * 0.08;
      }

      height[y * size + x] = h;
      const idx = (y * size + x) * 4;
      aImg.data[idx] = r;
      aImg.data[idx + 1] = g;
      aImg.data[idx + 2] = b;
      aImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  const normalCanvas = heightToNormalCanvas(height, size, 1.5);

  return {
    tileMap: finalizeTexture(albedoCanvas, { srgb: true, repeatX: 3, repeatY: 4, anisotropy: aniso }),
    tileNormal: finalizeTexture(normalCanvas, { srgb: false, repeatX: 3, repeatY: 4, anisotropy: aniso }),
  };
}

function generateCardboard(size: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size);
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const corrugation = Math.sin(v * size * 0.45) * 0.035;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const fiber = tileableFbm(u, v, 12, 3, 607);
      const speck = hash2(x, y, 619);

      const tone = 0.85 + (fiber - 0.5) * 0.2 + corrugation + (speck - 0.5) * 0.06;
      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round(clamp01(0.62 * tone) * 255);
      img.data[idx + 1] = Math.round(clamp01(0.47 * tone) * 255);
      img.data[idx + 2] = Math.round(clamp01(0.31 * tone) * 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Subtle kraft packing tape strip across top seam
  ctx.fillStyle = 'rgba(182, 148, 98, 0.48)';
  ctx.fillRect(0, size * 0.45, size, size * 0.1);
  ctx.strokeStyle = 'rgba(65, 48, 30, 0.25)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, size * 0.5);
  ctx.lineTo(size, size * 0.5);
  ctx.stroke();

  return finalizeTexture(canvas, { srgb: true });
}

function generateFakeAo(size: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size);
  ctx.clearRect(0, 0, size, size);

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, size * 0.06, half, half, half);
  grad.addColorStop(0.0, 'rgba(4, 7, 12, 0.62)');
  grad.addColorStop(0.45, 'rgba(4, 7, 12, 0.34)');
  grad.addColorStop(0.8, 'rgba(4, 7, 12, 0.10)');
  grad.addColorStop(1.0, 'rgba(4, 7, 12, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  return finalizeTexture(canvas, { srgb: true, clamp: true });
}

function generateLitWindowMap(size: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size);

  // Warm tungsten interior backdrop with natural depth falloff toward ceiling/corners
  const bg = ctx.createRadialGradient(size * 0.5, size * 0.54, size * 0.05, size * 0.5, size * 0.52, size * 0.68);
  bg.addColorStop(0.0, '#ffe4a8');
  bg.addColorStop(0.36, '#ebb05c');
  bg.addColorStop(0.74, '#9a4d22');
  bg.addColorStop(1.0, '#2c1409');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  // Soft warm ceiling valance shadow across top 14%
  const topShadow = ctx.createLinearGradient(0, 0, 0, size * 0.24);
  topShadow.addColorStop(0.0, 'rgba(24, 10, 4, 0.85)');
  topShadow.addColorStop(0.55, 'rgba(42, 18, 7, 0.42)');
  topShadow.addColorStop(1.0, 'rgba(42, 18, 7, 0.0)');
  ctx.fillStyle = topShadow;
  ctx.fillRect(0, 0, size, size * 0.24);

  // Subtle silhouette of an interior lampshade & furniture softness near lower third
  const sillGlow = ctx.createLinearGradient(0, size * 0.75, 0, size);
  sillGlow.addColorStop(0.0, 'rgba(30, 14, 6, 0.0)');
  sillGlow.addColorStop(1.0, 'rgba(22, 10, 5, 0.42)');
  ctx.fillStyle = sillGlow;
  ctx.fillRect(0, size * 0.75, size, size * 0.25);

  // Draped sheer curtains on left (~30%) and right (~30%) with soft pleated folds
  const drawSheerCurtain = (isRight: boolean) => {
    const curtainWidth = size * 0.31;
    for (let y = 0; y < size; y++) {
      const ny = y / size;
      // Slight tie-back inward curve near mid-height
      const drapeCurve = Math.sin(ny * Math.PI) * size * 0.035;
      const edgeW = curtainWidth - drapeCurve;
      const startX = isRight ? size - edgeW : 0;
      const endX = isRight ? size : edgeW;
      const span = Math.max(1, endX - startX);

      for (let x = Math.floor(startX); x < Math.ceil(endX); x++) {
        const localT = (x - startX) / span;
        const innerDist = isRight ? localT : 1 - localT;
        const pleat = Math.sin(localT * Math.PI * 7.0 + ny * 1.4) * 0.5 + 0.5;
        const edgeFeather = smoothstep(0.0, 0.14, innerDist);
        const alpha = (0.34 + pleat * 0.32) * edgeFeather;

        const r = Math.round(186 + pleat * 52);
        const g = Math.round(126 + pleat * 44);
        const b = Math.round(74 + pleat * 28);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  };

  drawSheerCurtain(false);
  drawSheerCurtain(true);

  return finalizeTexture(canvas, { srgb: true, clamp: true });
}

function generateCafeSignMap(width: number, height: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvasRect(width, height);

  // Deep weathered dark-emerald enamel signboard with dim warm center glow
  const bg = ctx.createRadialGradient(width * 0.5, height * 0.48, 12, width * 0.5, height * 0.5, width * 0.56);
  bg.addColorStop(0.0, '#1a2924');
  bg.addColorStop(0.55, '#101b18');
  bg.addColorStop(1.0, '#090f0e');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Double aged-brass ornamental border
  ctx.strokeStyle = 'rgba(201, 156, 82, 0.72)';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(8, 8, width - 16, height - 16);
  ctx.strokeStyle = 'rgba(201, 156, 82, 0.35)';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(14, 14, width - 28, height - 28);

  // Arabic café name: «قهوة الرصيف»
  ctx.save();
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(242, 184, 109, 0.55)';
  ctx.shadowBlur = 10;
  ctx.fillStyle = '#f3d29c';
  ctx.font = '700 44px "Cairo", "Tajawal", "Tahoma", sans-serif';
  ctx.fillText('قهوة الرصيف', width * 0.5, 52);

  ctx.shadowBlur = 4;
  ctx.fillStyle = 'rgba(220, 182, 126, 0.72)';
  ctx.font = '500 17px "Cairo", "Tajawal", "Tahoma", sans-serif';
  ctx.fillText('تأسست ١٩٧٨', width * 0.5, 96);
  ctx.restore();

  // Subtle corner grime vignette so sign looks atmospheric and aged
  const vig = ctx.createRadialGradient(width * 0.5, height * 0.5, width * 0.25, width * 0.5, height * 0.5, width * 0.6);
  vig.addColorStop(0.0, 'rgba(0, 0, 0, 0.0)');
  vig.addColorStop(1.0, 'rgba(4, 7, 9, 0.42)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, width, height);

  return finalizeTexture(canvas, { srgb: true, clamp: true });
}

function generatePlaque14Map(size: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size);

  ctx.fillStyle = '#131d29';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = '#b9934c';
  ctx.lineWidth = 4;
  ctx.strokeRect(6, 6, size - 12, size - 12);

  ctx.strokeStyle = 'rgba(185, 147, 76, 0.45)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(12, 12, size - 24, size - 24);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#efe6d0';
  ctx.font = '700 48px "Cairo", "Tajawal", sans-serif';
  ctx.fillText('١٤', size * 0.5, size * 0.43);

  ctx.fillStyle = 'rgba(225, 206, 170, 0.85)';
  ctx.font = '600 22px "IBM Plex Mono", monospace';
  ctx.fillText('14', size * 0.5, size * 0.77);

  return finalizeTexture(canvas, { srgb: true, clamp: true });
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTextureSet {
  const aniso = Math.min(8, Math.max(1, maxAnisotropy));
  const size = 512;

  const asphalt = generateAsphalt(size, aniso);
  const puddleMask = generatePuddleMask(size, aniso);
  const brick = generateBrick(size, aniso);
  const wood = generateWood(size, aniso);
  const plaster = generatePlaster(size, aniso);
  const tile = generateTile(size, aniso);
  const cardboardMap = generateCardboard(size);
  const fakeAoMap = generateFakeAo(256);
  const litWindowMap = generateLitWindowMap(256);
  const cafeSignMap = generateCafeSignMap(512, 128);
  const plaque14Map = generatePlaque14Map(128);

  const allTextures: THREE.CanvasTexture[] = [
    asphalt.asphaltMap,
    asphalt.asphaltNormal,
    asphalt.asphaltOrm,
    puddleMask,
    brick.brickMap,
    brick.brickNormal,
    brick.brickOrm,
    wood.woodMap,
    wood.woodNormal,
    wood.woodOrm,
    plaster.plasterMap,
    plaster.plasterNormal,
    plaster.plasterOrm,
    tile.tileMap,
    tile.tileNormal,
    cardboardMap,
    fakeAoMap,
    litWindowMap,
    cafeSignMap,
    plaque14Map,
  ];

  return {
    ...asphalt,
    puddleMask,
    ...brick,
    ...wood,
    ...plaster,
    ...tile,
    cardboardMap,
    fakeAoMap,
    litWindowMap,
    cafeSignMap,
    plaque14Map,
    dispose() {
      for (const tex of allTextures) {
        tex.dispose();
      }
    },
  };
}
