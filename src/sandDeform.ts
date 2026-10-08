import * as THREE from 'three';
import {
  TERRAIN_SEGS, TERRAIN_SIZE, isSand, setDisplacementSampler,
} from './island';

// A worn path rather than crisp prints: a soft trough with a low rim of sand
// pushed to the sides. Every mark heals away over LIFE seconds.
const LIFE = 10.0; // seconds until the sand is flat again
const HOLD = 0.25; // fraction of LIFE the mark keeps full depth
const DEPTH = 0.34; // trough depth
const SIGMA = 0.68; // trough radius
const BERM = 0.5; // rim height as a fraction of DEPTH
const BERM_R = 1.5; // rim radius in sigmas
const BERM_W = 0.55; // rim width in sigmas
const SPACING = 0.14; // distance between stamps
const MAX_DEPTH = DEPTH * 1.25;
const MAX_BERM = DEPTH * BERM;
const SOFTEN = 0.22; // per-rebuild blur weight: sand slumping into the hollow
const REBUILD_HZ = 30; // healing is slow, so the field is rebuilt at 30 Hz

interface Stamp {
  x: number;
  z: number;
  age: number;
}

// depth multiplier: full while held, then smoothstep down to flat
function envelope(age: number): number {
  const t = (age / LIFE - HOLD) / (1 - HOLD);
  if (t <= 0) return 1;
  if (t >= 1) return 0;
  return 1 - t * t * (3 - 2 * t);
}

export function createSandDeform(island: THREE.Mesh): { update: (dt: number, pos: THREE.Vector3) => void } {
  const W = TERRAIN_SEGS + 1;
  const cell = TERRAIN_SIZE / TERRAIN_SEGS;
  const half = TERRAIN_SIZE / 2;

  const field = new Float32Array(W * W);
  const scratch = new Float32Array(W * W);
  const baseY = new Float32Array(W * W);
  const attr = island.geometry.getAttribute('position') as THREE.BufferAttribute;
  const positions = attr.array as Float32Array;
  for (let i = 0; i < W * W; i++) baseY[i] = positions[i * 3 + 1];

  const stamps: Stamp[] = [];
  // inclusive cell bounds already written to the vertex buffer
  let wx0 = 0, wx1 = -1, wz0 = 0, wz1 = -1;
  let acc = 0;
  let dirty = false;

  const clampCol = (v: number) => Math.max(0, Math.min(W - 1, v));
  const colOf = (world: number) => clampCol(Math.floor((world + half) / cell));

  // height of the deformation field at an arbitrary point (bilinear)
  function displacementAt(x: number, z: number): number {
    const fx = (x + half) / cell;
    const fz = (z + half) / cell;
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    if (ix < 0 || iz < 0 || ix >= W - 1 || iz >= W - 1) return 0;
    const u = fx - ix;
    const v = fz - iz;
    const a = field[iz * W + ix];
    const b = field[iz * W + ix + 1];
    const c = field[(iz + 1) * W + ix];
    const d = field[(iz + 1) * W + ix + 1];
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  }
  setDisplacementSampler(displacementAt);

  function accumulate(): void {
    if (stamps.length === 0) return;

    const reach = SIGMA * (BERM_R + BERM_W * 2);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const s of stamps) {
      if (s.x - reach < x0) x0 = s.x - reach;
      if (s.x + reach > x1) x1 = s.x + reach;
      if (s.z - reach < z0) z0 = s.z - reach;
      if (s.z + reach > z1) z1 = s.z + reach;
    }

    const nx0 = colOf(x0);
    const nx1 = colOf(x1);
    const nz0 = colOf(z0);
    const nz1 = colOf(z1);

    // drop the previous field so the union stays correct as the player moves on
    if (wx1 >= wx0) {
      for (let iz = wz0; iz <= wz1; iz++) field.fill(0, iz * W + wx0, iz * W + wx1 + 1);
    }
    // keep the cells we already wrote, they still hold valid marks
    wx0 = Math.min(wx0, nx0); wx1 = Math.max(wx1, nx1);
    wz0 = Math.min(wz0, nz0); wz1 = Math.max(wz1, nz1);

    for (const s of stamps) {
      const amp = envelope(s.age);
      if (amp <= 0) continue;
      const sx0 = colOf(s.x - reach);
      const sx1 = colOf(s.x + reach);
      const sz0 = colOf(s.z - reach);
      const sz1 = colOf(s.z + reach);
      for (let iz = sz0; iz <= sz1; iz++) {
        const vz = iz * cell - half;
        for (let ix = sx0; ix <= sx1; ix++) {
          const vx = ix * cell - half;
          const t = Math.hypot(vx - s.x, vz - s.z) / SIGMA;
          if (t > BERM_R + BERM_W * 2.5) continue;
          const trough = -DEPTH * Math.exp(-t * t);
          const br = (t - BERM_R) / BERM_W;
          const berm = MAX_BERM * Math.exp(-br * br);
          const i = iz * W + ix;
          field[i] += (trough + berm) * amp;
          if (field[i] < -MAX_DEPTH) field[i] = -MAX_DEPTH;
          else if (field[i] > MAX_BERM) field[i] = MAX_BERM;
        }
      }
    }

    soften();
    writeVertices();
  }

  // one blur pass makes the trough slump and the rim spread, so the sand
  // visibly morphs instead of holding a stamped shape
  function soften(): void {
    for (let iz = wz0; iz <= wz1; iz++) {
      scratch.set(field.subarray(iz * W + wx0, iz * W + wx1 + 1), iz * W + wx0);
    }
    for (let iz = wz0; iz <= wz1; iz++) {
      const north = iz > wz0 ? iz - 1 : iz;
      const south = iz < wz1 ? iz + 1 : iz;
      for (let ix = wx0; ix <= wx1; ix++) {
        const west = ix > wx0 ? ix - 1 : ix;
        const east = ix < wx1 ? ix + 1 : ix;
        const avg = (
          scratch[north * W + ix] + scratch[south * W + ix] +
          scratch[iz * W + west] + scratch[iz * W + east]
        ) * 0.25;
        const i = iz * W + ix;
        field[i] += (avg - field[i]) * SOFTEN;
      }
    }
  }

  function writeVertices(): void {
    // the renderer clears ranges after uploading; clear first so they can never
    // pile up if a rebuild happens without a render in between
    attr.clearUpdateRanges();
    for (let iz = wz0; iz <= wz1; iz++) {
      const row = iz * W;
      for (let ix = wx0; ix <= wx1; ix++) {
        positions[(row + ix) * 3 + 1] = baseY[row + ix] + field[row + ix];
      }
      attr.addUpdateRange((row + wx0) * 3, (wx1 - wx0 + 1) * 3);
    }
    attr.needsUpdate = true;
  }

  function clearField(): void {
    if (wx1 < wx0) return;
    attr.clearUpdateRanges();
    for (let iz = wz0; iz <= wz1; iz++) {
      const row = iz * W;
      for (let ix = wx0; ix <= wx1; ix++) positions[(row + ix) * 3 + 1] = baseY[row + ix];
      attr.addUpdateRange((row + wx0) * 3, (wx1 - wx0 + 1) * 3);
    }
    field.fill(0);
    attr.needsUpdate = true;
    wx0 = 0; wx1 = -1; wz0 = 0; wz1 = -1;
  }

  function update(dt: number, pos: THREE.Vector3): void {
    for (const s of stamps) s.age += dt;
    while (stamps.length > 0 && stamps[0].age > LIFE) stamps.shift();

    const last = stamps[stamps.length - 1];
    const moved = !last || Math.hypot(pos.x - last.x, pos.z - last.z) > SPACING;
    if (moved && isSand(pos.x, pos.z)) {
      stamps.push({ x: pos.x, z: pos.z, age: 0 });
      if (stamps.length > 900) stamps.shift();
      dirty = true;
    }

    acc += dt;
    if (acc < 1 / REBUILD_HZ) return;
    acc = 0;

    if (stamps.length === 0) {
      if (dirty || wx1 >= wx0) clearField();
      dirty = false;
      return;
    }
    accumulate();
    dirty = false;
  }

  return { update };
}