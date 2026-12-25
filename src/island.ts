import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  attribute, mix, positionWorld, smoothstep, step, texture, uv, vec2, vec3,
} from 'three/tsl';
import { COAST_RADII, COAST_SAMPLES } from './coast';
import { waterHeightAt } from './water';

function coastSample(i: number): number {
  return COAST_RADII[(i + COAST_SAMPLES) % COAST_SAMPLES];
}

export function coastRadius(theta: number): number {
  let t = theta / (Math.PI * 2);
  while (t < 0) t += 1;
  while (t >= 1) t -= 1;
  const f = t * COAST_SAMPLES;
  const i0 = Math.floor(f) % COAST_SAMPLES;
  const i1 = (i0 + 1) % COAST_SAMPLES;
  const frac = f - Math.floor(f);
  return coastSample(i0) * (1 - frac) + coastSample(i1) * frac;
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

// Dynamic world-space bounding box of the island + shore swash margin, derived
// directly from COAST_RADII so wet-sand and trail overlays never clip edges.
export const ISLAND_BOUNDS = (() => {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < COAST_SAMPLES; i++) {
    const theta = (i / COAST_SAMPLES) * Math.PI * 2;
    const r = coastSample(i);
    const x = Math.cos(theta) * r;
    const z = Math.sin(theta) * r * WIDTH_SCALE;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const margin = 16;
  const half = TERRAIN_SIZE / 2;
  return {
    minX: Math.max(-half, Math.floor(minX - margin)),
    maxX: Math.min(half, Math.ceil(maxX + margin)),
    minZ: Math.max(-half, Math.floor(minZ - margin)),
    maxZ: Math.min(half, Math.ceil(maxZ + margin)),
  };
})();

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
  // slightly thinner sand toward the screen's top/left (theta near PI),
  // capped so the beach never collapses into a steep cliff
  const topLeft = Math.max(0, Math.cos(theta - Math.PI));
  const dStart = Math.min(
    0.89,
    0.84 + 0.04 * Math.sin(theta * 3 + 1.7) + 0.025 * Math.sin(theta * 7 + 0.4) + 0.05 * topLeft * topLeft
  );

  const grass = 2.6 - 1.2 * smooth(0.0, dStart, d); // 2.6 -> 1.4
  const sand = 1.4 - 1.05 * smooth(dStart, 1.0, d); // 1.4 -> 0.35
  const seabed = 0.35 - 7.5 * smooth(1.0, 1.8, d); // 0.35 -> -7.15

  if (d < dStart) return grass;
  if (d < 1.0) return sand;
  return seabed;
}

export function isUnderwater(x: number, z: number): boolean {
  return groundHeight(x, z) < 0;
}

// the sand band including wet shore sand exposed by receding waves
export function isSand(x: number, z: number): boolean {
  const h = groundHeight(x, z);
  return h > -0.6 && h <= 1.15;
}

// smooth 0..1 mask across dry and wet sand so deformation never pulls grass or deep seabed
export function sandWeight(x: number, z: number): number {
  const h = groundHeight(x, z);
  return smooth(-0.6, -0.35, h) * (1 - smooth(0.95, 1.15, h));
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
  const half = TERRAIN_SIZE / 2;
  const i = (x + half) * PX, j = (z + half) * PX;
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

// sand texture: natural warm golden beach sand with subtle wind ripples
// and crisp grain variation (no chunky stripes or blurry blotches)
function sandColor(x: number, z: number): [number, number, number] {
  const half = TERRAIN_SIZE / 2;
  const i = (x + half) * PX, j = (z + half) * PX;
  const r = hs(Math.floor(i), Math.floor(j), 21);
  const r2 = hs(Math.floor(i * 0.5), Math.floor(j * 0.5), 27);
  const n1 = vn(i * 0.01, j * 0.01, 6);
  const n2 = vn(i * 0.045, j * 0.045, 7);
  const n3 = vn(i * 0.16, j * 0.16, 15);
  // subtle, wide-spaced wind ripples warped softly by low-freq noise
  const warp = vn(i * 0.008 + 40, j * 0.008, 9) * 5.0;
  const ripplePhase = (i * 0.025 + j * 0.055) + warp;
  const ripple = Math.sin(ripplePhase * Math.PI) * 0.5 + 0.5;
  const ridge = Math.pow(ripple, 2.2);
  let s: [number, number, number] = [
    235 + 11 * (n1 - 0.5) + 7 * (n2 - 0.5) + 6 * (n3 - 0.5) + (r - 0.5) * 14,
    211 + 10 * (n1 - 0.5) + 7 * (n2 - 0.5) + 5 * (n3 - 0.5) + (r - 0.5) * 13,
    162 + 9 * (n1 - 0.5) + 6 * (n2 - 0.5) + 5 * (n3 - 0.5) + (r - 0.5) * 12,
  ];
  // gentle ripple shading instead of dark brown stripes
  s[0] -= 6 * ridge;
  s[1] -= 10 * ridge;
  s[2] -= 13 * ridge;
  // subtle bright/dark quartz & mineral specks
  if (r > 0.90) { s[0] += 13; s[1] += 12; s[2] += 10; }
  else if (r < 0.09) { s[0] -= 14; s[1] -= 13; s[2] -= 11; }
  if (r2 > 0.96) { s[0] += 8; s[1] += 7; s[2] += 6; }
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
      } else if (h > -1.2) {
        // Keep granular sand well below the lowest wave trough so receding
        // waves never uncover a flat, grainless dark seabed patch.
        const s = sandColor(x, z);
        const depthDarken = 1 + Math.min(0, h) * 0.12;
        id.data[k] = Math.round(s[0] * depthDarken);
        id.data[k + 1] = Math.round(s[1] * depthDarken);
        id.data[k + 2] = Math.round(s[2] * depthDarken);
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

// fine granular sand relief dominated by crisp high-frequency grains
// so the surface reads like dry sand up close instead of smooth blobs.
function createGrainNormalTexture(): THREE.DataTexture {
  const S = 512;
  const height = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const v = y / S;
      let n = 0.14 * tileNoise(u * 12, v * 12, 12, 51);
      n += 0.22 * tileNoise(u * 48, v * 48, 48, 52);
      n += 0.34 * tileNoise(u * 160, v * 160, 160, 53);
      n += 0.30 * hs(x, y, 54);
      height[y * S + x] = n;
    }
  }

  const data = new Uint8Array(S * S * 4);
  const strength = 3.2;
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

// Real per-cell shoreline wetness field applied directly to the island's sand
// material (no floating overlay mesh). Cells soak only when the actual water
// wave rises over them, then evaporate inward from their dry outer edges.
const WET_W = 512;
const WET_H = 400;
const WET_MIN_X = ISLAND_BOUNDS.minX;
const WET_MAX_X = ISLAND_BOUNDS.maxX;
const WET_MIN_Z = ISLAND_BOUNDS.minZ;
const WET_MAX_Z = ISLAND_BOUNDS.maxZ;
const WET_HZ = 20;

let wetField: Float32Array | null = null;
let wetScratch: Float32Array | null = null;
let wetData: Uint8Array | null = null;
let wetTex: THREE.DataTexture | null = null;
let wetNoise: Float32Array | null = null;
let wetHeight: Float32Array | null = null;
let wetMask: Float32Array | null = null;
let wetWorldX: Float32Array | null = null;
let wetWorldZ: Float32Array | null = null;
let shoreIndices: number[] = [];
let wetAcc = 0;

function initWetSand(): THREE.DataTexture {
  wetField = new Float32Array(WET_W * WET_H);
  wetScratch = new Float32Array(WET_W * WET_H);
  wetData = new Uint8Array(WET_W * WET_H * 4);
  wetNoise = new Float32Array(WET_W * WET_H);
  wetHeight = new Float32Array(WET_W * WET_H);
  wetMask = new Float32Array(WET_W * WET_H);
  wetWorldX = new Float32Array(WET_W * WET_H);
  wetWorldZ = new Float32Array(WET_W * WET_H);
  shoreIndices = [];

  for (let j = 0; j < WET_H; j++) {
    const wz = WET_MIN_Z + (j / (WET_H - 1)) * (WET_MAX_Z - WET_MIN_Z);
    const row = j * WET_W;
    for (let i = 0; i < WET_W; i++) {
      const wx = WET_MIN_X + (i / (WET_W - 1)) * (WET_MAX_X - WET_MIN_X);
      const idx = row + i;
      const h = groundHeight(wx, wz);
      wetWorldX[idx] = wx;
      wetWorldZ[idx] = wz;
      wetHeight[idx] = h;
      // Cover the entire possible swash range (including troughs below y=0)
      // so the whole area the wave touched stays uniformly wet until it dries.
      const mask = 1 - smooth(0.92, 1.15, h);
      wetMask[idx] = mask;
      // organic drying variation so edges break up naturally
      const n = vn(wx * 0.42, wz * 0.42, 61) * 0.65 + vn(wx * 1.15, wz * 1.15, 67) * 0.35;
      wetNoise[idx] = n;
      wetData[idx * 4 + 3] = 255;
      if (h > -0.8 && h < 1.12) {
        shoreIndices.push(idx);
      }
    }
  }

  wetTex = new THREE.DataTexture(wetData, WET_W, WET_H, THREE.RGBAFormat, THREE.UnsignedByteType);
  wetTex.flipY = false;
  wetTex.magFilter = THREE.LinearFilter;
  wetTex.minFilter = THREE.LinearFilter;
  wetTex.generateMipmaps = false;
  wetTex.needsUpdate = true;
  return wetTex;
}

export function updateWetSand(dt: number, t: number): void {
  if (!wetField || !wetScratch || !wetData || !wetTex || !wetNoise || !wetHeight || !wetMask || !wetWorldX || !wetWorldZ) {
    return;
  }
  wetAcc += dt;
  if (wetAcc < 1 / WET_HZ) return;
  const stepDt = Math.min(wetAcc, 0.15);
  wetAcc = 0;

  wetScratch.set(wetField);
  let changed = false;

  for (let s = 0; s < shoreIndices.length; s++) {
    const idx = shoreIndices[s];
    const h = wetHeight[idx];
    const wx = wetWorldX[idx];
    const wz = wetWorldZ[idx];
    const prev = wetScratch[idx];
    const wLevel = waterHeightAt(wx, wz, t);

    let next = prev;
    if (wLevel >= h - 0.05) {
      // Physically touched by the visible wave edge -> immediately soaked
      next = 1.0;
    } else if (prev > 0) {
      // Strict edge-first drying: interior cells stay fully wet until a dry
      // neighbor reaches them, so the drying front marches inward fast with
      // virtually no pause.
      const col = idx % WET_W;
      const row = (idx - col) / WET_W;
      const wL = col > 0 ? wetScratch[idx - 1] : prev;
      const wR = col < WET_W - 1 ? wetScratch[idx + 1] : prev;
      const wU = row > 0 ? wetScratch[idx - WET_W] : prev;
      const wD = row < WET_H - 1 ? wetScratch[idx + WET_W] : prev;
      const minNeighbor = Math.min(wL, wR, wU, wD);
      const edgeExposure = Math.max(0, prev - minNeighbor) * 1.4
        + Math.max(0, 1 - (wL + wR + wU + wD) * 0.25);

      if (edgeExposure > 0.02) {
        const evapNoise = 0.72 + wetNoise[idx] * 0.56;
        // Two-stage real beach drying: fast initial drainage right after the
        // wave leaves, slowing into gradual evaporation near the waterline.
        const drainBoost = 0.55 + prev * 1.15;
        const shoreHold = smooth(-0.25, 0.35, h) * 0.65 + 0.35;
        const rate = edgeExposure * 1.05 * drainBoost * shoreHold * evapNoise;
        next = Math.max(0, prev - rate * stepDt);
      }
    }

    if (Math.abs(next - prev) > 0.001) {
      wetField[idx] = next;
      const byte = Math.round(next * wetMask[idx] * 255);
      wetData[idx * 4] = byte;
      changed = true;
    }
  }

  if (changed) wetTex.needsUpdate = true;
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
  // sand deformation rewrites vertex Y, normals, and tint locally
  pos.setUsage(THREE.DynamicDrawUsage);
  const colors = new Float32Array(pos.count * 3);
  colors.fill(1);
  const colorAttr = new THREE.BufferAttribute(colors, 3);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('color', colorAttr);

  geo.computeVertexNormals();
  (geo.attributes.normal as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);

  const terrainTex = createTerrainTexture();
  const wetnessTex = initWetSand();

  const wuv = vec2(
    positionWorld.x.sub(WET_MIN_X).div(WET_MAX_X - WET_MIN_X),
    positionWorld.z.sub(WET_MIN_Z).div(WET_MAX_Z - WET_MIN_Z)
  );
  const inWetBounds = step(0.0, wuv.x).mul(step(wuv.x, 1.0)).mul(step(0.0, wuv.y)).mul(step(wuv.y, 1.0));
  const wetness = texture(wetnessTex, wuv.clamp(0.002, 0.998)).r.mul(inWetBounds);

  const mat = new MeshStandardNodeMaterial({
    normalMap: createGrainNormalTexture(),
    normalScale: new THREE.Vector2(0.75, 0.75),
    flatShading: false,
  });
  // Surface sheen drains fast while remaining pore darkening tapers off softly
  const wetSoft = wetness.mul(wetness).mul(wetness.mul(-2.0).add(3.0));
  const surfaceSheen = smoothstep(0.45, 0.95, wetness);
  const baseCol = texture(terrainTex, uv()).rgb.mul(attribute('color', 'vec3'));
  mat.colorNode = baseCol.mul(mix(vec3(1.0, 1.0, 1.0), vec3(0.68, 0.59, 0.47), wetSoft));
  mat.roughnessNode = mix(1.0, 0.65, surfaceSheen);
  return new THREE.Mesh(geo, mat);
}
