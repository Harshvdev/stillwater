import * as THREE from 'three';
import { COAST_RADII, COAST_SAMPLES } from './coast';

export function coastRadius(theta: number): number {
  let t = theta / (Math.PI * 2);
  while (t < 0) t += 1;
  while (t >= 1) t -= 1;
  const f = t * COAST_SAMPLES;
  const i0 = Math.floor(f) % COAST_SAMPLES;
  const i1 = (i0 + 1) % COAST_SAMPLES;
  const frac = f - Math.floor(f);
  return COAST_RADII[i0] * (1 - frac) + COAST_RADII[i1] * frac;
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const WIDTH_SCALE = 1.3;

// island grid: 260 units across. TERRAIN_SEGS sets the quad size, which bounds
// how finely the sand can be deformed (260/384 = 0.68 units per quad).
export const TERRAIN_SIZE = 260;
export const TERRAIN_SEGS = 384;

// one grain tile covers 2 world units, so the tile repeats across the island
const GRAIN_TILE_UNITS = 2;
const GRAIN_TILE_COUNT = TERRAIN_SIZE / GRAIN_TILE_UNITS;

// world height of the terrain (island + seabed) at x,z
export function groundHeight(x: number, z: number): number {
  const sz = z / WIDTH_SCALE;
  const r = Math.hypot(x, sz);
  const theta = Math.atan2(sz, x);
  const d = r / coastRadius(theta);

  // wavy grass/sand boundary so the shoreline isn't a perfect ring;
  // extra-thin sand toward the screen's top/left (theta near PI)
  const topLeft = Math.max(0, Math.cos(theta - Math.PI));
  const dStart = 0.86 + 0.05 * Math.sin(theta * 3 + 1.7) + 0.03 * Math.sin(theta * 7 + 0.4) + 0.09 * topLeft * topLeft;

  const grass = 2.6 - 0.9 * smooth(0.0, dStart * 0.75, d); // 2.6 -> 1.7
  const sand = 1.7 - 1.35 * smooth(dStart, 1.0, d); // 1.7 -> 0.35
  const seabed = 0.35 - 7.5 * smooth(1.0, 1.8, d); // 0.35 -> -7.15

  if (d < dStart * 0.75) return grass;
  if (d < 1.0) return sand;
  return seabed;
}

export function isUnderwater(x: number, z: number): boolean {
  return groundHeight(x, z) < 0;
}

// the sand band the terrain texture paints; the deformation uses the same test
export function isSand(x: number, z: number): boolean {
  const h = groundHeight(x, z);
  return h > 0.15 && h <= 1.15;
}

// sand deformation registers a sampler here so surfaceHeight() can include it
type DisplacementSampler = (x: number, z: number) => number;
let displacementSampler: DisplacementSampler = () => 0;

export function setDisplacementSampler(fn: DisplacementSampler): void {
  displacementSampler = fn;
}

function cornerHeight(x: number, z: number): number {
  return groundHeight(x, z) + displacementSampler(x, z);
}

// Match the rendered island triangles at runtime.
// createIsland() builds a TERRAIN_SEGS grid from cornerHeight(); this
// interpolates the same two triangles, so walking uses the visible surface.
export function surfaceHeight(x: number, z: number): number {
  const cell = TERRAIN_SIZE / TERRAIN_SEGS;
  const fx = (x + TERRAIN_SIZE / 2) / cell;
  const fz = (z + TERRAIN_SIZE / 2) / cell;
  const ix = Math.max(0, Math.min(TERRAIN_SEGS - 1, Math.floor(fx)));
  const iz = Math.max(0, Math.min(TERRAIN_SEGS - 1, Math.floor(fz)));
  const u = Math.max(0, Math.min(1, fx - ix));
  const v = Math.max(0, Math.min(1, fz - iz));
  const x0 = ix * cell - TERRAIN_SIZE / 2;
  const z0 = iz * cell - TERRAIN_SIZE / 2;
  const h00 = cornerHeight(x0, z0);
  const h10 = cornerHeight(x0 + cell, z0);
  const h01 = cornerHeight(x0, z0 + cell);
  const h11 = cornerHeight(x0 + cell, z0 + cell);
  if (u + v <= 1) {
    return h00 * (1 - u - v) + h10 * u + h01 * v;
  }
  return h10 * (1 - v) + h01 * (1 - u) + h11 * (u + v - 1);
}

function terrainColor(h: number, x: number, z: number): THREE.Color {
  const patch = 0.9 + 0.2 * Math.abs(Math.sin(x * 0.175 + z * 0.25) * Math.cos(x * 0.1 - z * 0.15));
  if (h > 1.15) {
    return new THREE.Color(0x6fc24e).multiplyScalar(patch);
  }
  if (h > 0.15) {
    return new THREE.Color(0xf2ddab).multiplyScalar(0.95 + 0.1 * patch);
  }
  return new THREE.Color(0xcbb98d).multiplyScalar(Math.max(0.55, 1 + h * 0.06));
}

// --- procedural grass texture ported from references/island.html ---
const hs = (i: number, j: number, s = 0): number => {
  const x = Math.sin(i * 127.1 + j * 311.7 + s * 74.7) * 43758.5453;
  return x - Math.floor(x);
};
const vn = (x: number, y: number, s = 0): number => {
  const i = Math.floor(x), j = Math.floor(y);
  let fx = x - i, fy = y - j;
  fx *= fx * (3 - 2 * fx);
  fy *= fy * (3 - 2 * fy);
  const a = hs(i, j, s), b = hs(i + 1, j, s), c = hs(i, j + 1, s), d = hs(i + 1, j + 1, s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
};

// reference samples i,j in [0,528) over 22 world units; convert to world units
const PX = 528 / 22;
function grassColor(x: number, z: number): [number, number, number] {
  const i = (x + 130) * PX, j = (z + 130) * PX;
  const ci = Math.floor(i / 2), cj = Math.floor(j / 2);
  const r = hs(ci, cj, 5);
  const n1 = vn(i * 0.012, j * 0.012);
  const n2 = vn(i * 0.06, j * 0.06, 2);
  const n3 = vn(i * 0.2, j * 0.2, 4);
  let g: [number, number, number] = [116 + 34 * n1 + (r - .5) * 8, 172 + 34 * n1 + (r - .5) * 10 + 4 * (n3 - .5), 62 + 14 * n2 + (r - .5) * 3];
  g[0] -= 6 * (n2 - .5);
  g[1] -= 9 * (n2 - .5);
  const ck = ((Math.floor(i / 24) + Math.floor(j / 24)) % 2) ? -2 : 2;
  g = [g[0] + ck, g[1] + ck, g[2] + ck];
  const dry = vn(i * 0.009 + 9, j * 0.009, 3);
  if (dry > 0.62) { const k = Math.min(1, (dry - 0.62) * 4); g[0] += 36 * k; g[1] += 2 * k; g[2] -= 2 * k; }
  const dk = vn(i * 0.015, j * 0.015, 8);
  if (dk < 0.38) { g[0] -= 12; g[1] -= 18; g[2] -= 4; }
  if (r > 0.93) { g[0] += 22; g[1] += 28; g[2] += 4; } else if (r < 0.07) { g[0] -= 22; g[1] -= 28; g[2] -= 6; }
  const f = hs(ci, cj, 11);
  if (f > 0.9988) return [246, 244, 232];
  if (f > 0.9978) return [232, 176, 40];
  return [Math.max(0, Math.min(255, g[0])), Math.max(0, Math.min(255, g[1])), Math.max(0, Math.min(255, g[2]))];
}

// sand texture: warm golden base with wavy ripple streaks + speckle grain,
// mirroring the style of grassColor and references/sand.png
function sandColor(x: number, z: number): [number, number, number] {
  const i = (x + 130) * PX, j = (z + 130) * PX;
  const ci = Math.floor(i / 2), cj = Math.floor(j / 2);
  const r = hs(ci, cj, 21);
  const n1 = vn(i * 0.012, j * 0.012, 6);
  const n2 = vn(i * 0.05, j * 0.05, 7);
  // diagonal wavy ripple ridges: phase warped by low-freq noise
  const warp = vn(i * 0.01 + 40, j * 0.01, 9) * 6.0;
  const ripplePhase = (i * 0.045 + j * 0.11) + warp;
  const ripple = Math.abs(Math.sin(ripplePhase * Math.PI)); // 0..1 ridge lines
  const ridge = Math.pow(ripple, 3.0); // thin dark lines
  let s: [number, number, number] = [
    236 + 14 * n1 + (r - 0.5) * 8,
    206 + 16 * n1 + (r - 0.5) * 8,
    148 + 12 * n2 + (r - 0.5) * 6,
  ];
  s[0] -= 12 * ridge;
  s[1] -= 30 * ridge;
  s[2] -= 44 * ridge;
  const dry = vn(i * 0.008 + 3, j * 0.008, 12);
  if (dry > 0.62) { const k = Math.min(1, (dry - 0.62) * 4); s[0] += 10 * k; s[1] += 4 * k; s[2] -= 4 * k; }
  if (r > 0.93) { s[0] += 12; s[1] += 10; s[2] += 6; } else if (r < 0.07) { s[0] -= 14; s[1] -= 12; s[2] -= 8; }
  const f = hs(ci, cj, 31);
  if (f > 0.9985) return [250, 246, 230];
  return [Math.max(0, Math.min(255, s[0])), Math.max(0, Math.min(255, s[1])), Math.max(0, Math.min(255, s[2]))];
}

function createTerrainTexture(): THREE.CanvasTexture {
  const W = 2048, H = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const id = ctx.createImageData(W, H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = (i / (W - 1)) * TERRAIN_SIZE - TERRAIN_SIZE / 2;
      const z = (j / (H - 1)) * TERRAIN_SIZE - TERRAIN_SIZE / 2;
      const h = groundHeight(x, z);
      const k = (j * W + i) * 4;
      if (h > 1.15) {
        const g = grassColor(x, z);
        id.data[k] = g[0]; id.data[k + 1] = g[1]; id.data[k + 2] = g[2];
      } else if (h > 0.15) {
        const s = sandColor(x, z);
        id.data[k] = s[0]; id.data[k + 1] = s[1]; id.data[k + 2] = s[2];
      } else {
        const c = terrainColor(h, x, z);
        id.data[k] = Math.round(Math.pow(c.r, 1 / 2.2) * 255);
        id.data[k + 1] = Math.round(Math.pow(c.g, 1 / 2.2) * 255);
        id.data[k + 2] = Math.round(Math.pow(c.b, 1 / 2.2) * 255);
      }
      id.data[k + 3] = 255;
    }
  }
  ctx.putImageData(id, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// value noise that wraps exactly at `period` lattice cells, so the tile repeats seamlessly
function tileNoise(x: number, y: number, period: number, s: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  let fx = x - i;
  let fy = y - j;
  fx *= fx * (3 - 2 * fx);
  fy *= fy * (3 - 2 * fy);
  const w = (v: number) => ((v % period) + period) % period;
  const a = hs(w(i), w(j), s);
  const b = hs(w(i + 1), w(j), s);
  const c = hs(w(i), w(j + 1), s);
  const d = hs(w(i + 1), w(j + 1), s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

// fine grain + micro-ripple relief. The baked albedo only varies colour, so
// without this the surface has no micro-shading and reads as flat paint.
function createGrainNormalTexture(): THREE.DataTexture {
  const S = 512;
  const height = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const v = y / S;
      let n = 0.5 * tileNoise(u * 8, v * 8, 8, 51);
      n += 0.3 * tileNoise(u * 32, v * 32, 32, 52);
      n += 0.16 * tileNoise(u * 128, v * 128, 128, 53);
      n += 0.06 * hs(x, y, 54);
      height[y * S + x] = n;
    }
  }

  const data = new Uint8Array(S * S * 4);
  const strength = 2.6;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const l = height[y * S + ((x - 1 + S) % S)];
      const r = height[y * S + ((x + 1) % S)];
      const d = height[((y - 1 + S) % S) * S + x];
      const u = height[((y + 1) % S) * S + x];
      let nx = -(r - l) * strength;
      let ny = -(u - d) * strength;
      const len = Math.hypot(nx, ny, 1);
      nx /= len;
      ny /= len;
      const k = (y * S + x) * 4;
      data[k] = Math.round((nx * 0.5 + 0.5) * 255);
      data[k + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[k + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
      data[k + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.repeat.set(GRAIN_TILE_COUNT, GRAIN_TILE_COUNT);
  tex.needsUpdate = true;
  return tex;
}

export function createIsland(): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGS, TERRAIN_SEGS);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, groundHeight(x, z));
  }
  // sand deformation rewrites vertex Y every frame
  pos.setUsage(THREE.DynamicDrawUsage);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    map: createTerrainTexture(),
    normalMap: createGrainNormalTexture(),
    normalScale: new THREE.Vector2(0.55, 0.55),
    flatShading: true,
    roughness: 1,
  });
  return new THREE.Mesh(geo, mat);
}
