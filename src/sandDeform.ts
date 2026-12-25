import * as THREE from 'three';
import {
  ISLAND_BOUNDS, TERRAIN_SEGS, TERRAIN_SIZE, groundHeight, isSand, sandWeight, setDisplacementSampler,
} from './island';

// Hybrid sand system:
// 1. Subtle, smooth terrain vertex depression masked strictly to sand (zero paper-wrinkling).
// 2. High-res world-space trail overlay (capsule-width groove + sunlit raised side ridges,
//    pre-lit to the scene sun so it renders crisp & fast on both WebGPU and WebGL).
// 3. Instanced 3D sand grain particles kicked up around the capsule's base while moving.

// --- 1. Terrain vertex depression (matches 260/384 ≈ 0.68 units/quad) ---
const DEPTH = 0.06;
const MAX_DEPTH = 0.075;
const SIGMA = 0.95;
const BERM = 0.22;
const BERM_R = 1.65;
const BERM_W = 0.85;
const MAX_BERM = DEPTH * BERM;
const MESH_SPACING = 0.2;
const FADE_TIME = 25.0;
const EPSILON = 0.0005;
const REBUILD_HZ = 30;

// --- 2. High-res sculpted trail overlay (covers the island bounds snugly) ---
const TW = 768;
const TH = 576;
const TRAIL_HALF_W = 0.48; // capsule-width loose furrow
const RIDGE_PEAK_T = 1.24; // pushed-up berm just outside the capsule wall
const RIDGE_WIDTH_T = 0.44;
const RIDGE_HEIGHT = 0.62;
const TRAIL_REACH = TRAIL_HALF_W * (RIDGE_PEAK_T + RIDGE_WIDTH_T * 2.8);
const TRAIL_EPS = 0.004;
const STAMP_STEP = 0.12;
const OVERLAY_BIAS = 0.018;
// Thermal erosion (angle-of-repose collapse) parameters in trailH units/texel:
// steep walls above REPOSE slump downward from ridge crests into the furrow.
const REPOSE = 0.14;
const SLUMP_RATE = 0.34;

// Fast deterministic hash for granular noise & crumbly edges
const hash2 = (x: number, y: number, s: number): number => {
  const n = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
  return n - Math.floor(n);
};

// Scene sun direction from main.ts: sun.position.set(30, 50, 10)
const SUN_LEN = Math.hypot(30, 50, 10);
const SUN_X = 30 / SUN_LEN;
const SUN_Y = 50 / SUN_LEN;
const SUN_Z = 10 / SUN_LEN;

// --- 3. Kicked-up 3D sand grains ---
const GRAIN_COUNT = 240;
const GRAVITY = 14;

export function createSandDeform(
  island: THREE.Mesh,
  scene: THREE.Scene
): { update: (dt: number, pos: THREE.Vector3) => void } {
  const W = TERRAIN_SEGS + 1;
  const cell = TERRAIN_SIZE / TERRAIN_SEGS;
  const half = TERRAIN_SIZE / 2;

  const field = new Float32Array(W * W);
  const baseY = new Float32Array(W * W);
  const sandMask = new Float32Array(W * W);

  const posAttr = island.geometry.getAttribute('position') as THREE.BufferAttribute;
  const normalAttr = island.geometry.getAttribute('normal') as THREE.BufferAttribute;
  const colorAttr = island.geometry.getAttribute('color') as THREE.BufferAttribute;
  const positions = posAttr.array as Float32Array;
  const normals = normalAttr.array as Float32Array;
  const colors = colorAttr.array as Float32Array;

  for (let iz = 0; iz < W; iz++) {
    const vz = iz * cell - half;
    const row = iz * W;
    for (let ix = 0; ix < W; ix++) {
      const vx = ix * cell - half;
      const i = row + ix;
      baseY[i] = positions[i * 3 + 1];
      sandMask[i] = sandWeight(vx, vz);
    }
  }

  // --- Overlay mesh aligned exactly to island grid vertices over the island bounds ---
  const clampCol = (v: number) => Math.max(0, Math.min(W - 1, v));
  const colOf = (world: number) => clampCol(Math.floor((world + half) / cell));

  const ox0 = colOf(ISLAND_BOUNDS.minX);
  const ox1 = colOf(ISLAND_BOUNDS.maxX);
  const oz0 = colOf(ISLAND_BOUNDS.minZ);
  const oz1 = colOf(ISLAND_BOUNDS.maxZ);
  const oSegX = ox1 - ox0;
  const oSegZ = oz1 - oz0;
  const minX = ox0 * cell - half;
  const maxX = ox1 * cell - half;
  const minZ = oz0 * cell - half;
  const maxZ = oz1 * cell - half;
  const oWidth = maxX - minX;
  const oDepth = maxZ - minZ;
  const texW = oWidth / (TW - 1);
  const texH = oDepth / (TH - 1);

  const overlayGeo = new THREE.PlaneGeometry(oWidth, oDepth, oSegX, oSegZ);
  overlayGeo.rotateX(-Math.PI / 2);
  overlayGeo.translate((minX + maxX) * 0.5, 0, (minZ + maxZ) * 0.5);
  const oPosAttr = overlayGeo.getAttribute('position') as THREE.BufferAttribute;
  const oPositions = oPosAttr.array as Float32Array;
  const oCols = oSegX + 1;
  for (let iz = 0; iz <= oSegZ; iz++) {
    for (let ix = 0; ix <= oSegX; ix++) {
      const oi = iz * oCols + ix;
      const ii = (oz0 + iz) * W + (ox0 + ix);
      oPositions[oi * 3 + 1] = baseY[ii] + OVERLAY_BIAS;
    }
  }
  oPosAttr.setUsage(THREE.DynamicDrawUsage);

  // High-res trail heightfield & RGBA texture (flipY = false: row 0 = maxZ / v=0)
  const trailH = new Float32Array(TW * TH);
  const trailScratch = new Float32Array(TW * TH);
  const trailMask = new Float32Array(TW * TH);
  const trailRGBA = new Uint8Array(TW * TH * 4);

  for (let ty = 0; ty < TH; ty++) {
    const wz = maxZ - (ty / (TH - 1)) * oDepth;
    const row = ty * TW;
    for (let tx = 0; tx < TW; tx++) {
      const wx = minX + (tx / (TW - 1)) * oWidth;
      trailMask[row + tx] = sandWeight(wx, wz);
    }
  }

  const trailTex = new THREE.DataTexture(trailRGBA, TW, TH, THREE.RGBAFormat, THREE.UnsignedByteType);
  trailTex.flipY = false;
  trailTex.magFilter = THREE.LinearFilter;
  trailTex.minFilter = THREE.LinearFilter;
  trailTex.generateMipmaps = false;
  trailTex.colorSpace = THREE.SRGBColorSpace;
  trailTex.needsUpdate = true;

  const overlayMat = new THREE.MeshBasicMaterial({
    map: trailTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const overlayMesh = new THREE.Mesh(overlayGeo, overlayMat);
  overlayMesh.renderOrder = 2;
  scene.add(overlayMesh);

  // --- Kicked-up 3D sand grain particles ---
  const grainGeo = new THREE.DodecahedronGeometry(0.024, 0);
  const grainMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.95,
    flatShading: true,
  });
  const grains = new THREE.InstancedMesh(grainGeo, grainMat, GRAIN_COUNT);
  grains.frustumCulled = false;

  const gPosX = new Float32Array(GRAIN_COUNT);
  const gPosY = new Float32Array(GRAIN_COUNT);
  const gPosZ = new Float32Array(GRAIN_COUNT);
  const gVelX = new Float32Array(GRAIN_COUNT);
  const gVelY = new Float32Array(GRAIN_COUNT);
  const gVelZ = new Float32Array(GRAIN_COUNT);
  const gAge = new Float32Array(GRAIN_COUNT);
  const gLife = new Float32Array(GRAIN_COUNT);
  const gScale = new Float32Array(GRAIN_COUNT);
  const gRotX = new Float32Array(GRAIN_COUNT);
  const gRotY = new Float32Array(GRAIN_COUNT);

  const dummy = new THREE.Object3D();
  const grainPalette = [0xe8c98e, 0xdcb978, 0xf2dca9, 0xcba667];
  const tmpColor = new THREE.Color();
  dummy.scale.setScalar(0);
  dummy.updateMatrix();
  for (let i = 0; i < GRAIN_COUNT; i++) {
    gAge[i] = 1;
    gLife[i] = 0;
    grains.setMatrixAt(i, dummy.matrix);
    tmpColor.setHex(grainPalette[i % grainPalette.length]);
    grains.setColorAt(i, tmpColor);
  }
  grains.instanceMatrix.needsUpdate = true;
  if (grains.instanceColor) grains.instanceColor.needsUpdate = true;
  scene.add(grains);

  let grainCursor = 0;
  let grainSpawnAcc = 0;

  function spawnGrain(x: number, y: number, z: number, moveX: number, moveZ: number): void {
    const i = grainCursor;
    grainCursor = (grainCursor + 1) % GRAIN_COUNT;

    const side = (Math.random() < 0.5 ? -1 : 1) * (0.28 + Math.random() * 0.22);
    const perpX = -moveZ;
    const perpZ = moveX;
    const jitter = (Math.random() - 0.5) * 0.24;

    gPosX[i] = x + perpX * side + moveX * (-0.15 + jitter);
    gPosY[i] = y + 0.02;
    gPosZ[i] = z + perpZ * side + moveZ * (-0.15 + jitter);

    const outSpeed = 0.45 + Math.random() * 0.65;
    const backSpeed = 0.2 + Math.random() * 0.5;
    gVelX[i] = perpX * Math.sign(side) * outSpeed - moveX * backSpeed + (Math.random() - 0.5) * 0.25;
    gVelY[i] = 0.75 + Math.random() * 0.7;
    gVelZ[i] = perpZ * Math.sign(side) * outSpeed - moveZ * backSpeed + (Math.random() - 0.5) * 0.25;

    gAge[i] = 0;
    gLife[i] = 0.22 + Math.random() * 0.2;
    gScale[i] = 0.65 + Math.random() * 0.75;
    gRotX[i] = Math.random() * Math.PI * 2;
    gRotY[i] = Math.random() * Math.PI * 2;
  }

  function updateGrains(dt: number): void {
    let anyChanged = false;
    for (let i = 0; i < GRAIN_COUNT; i++) {
      if (gLife[i] <= 0) continue;
      anyChanged = true;
      gAge[i] += dt;
      if (gAge[i] >= gLife[i]) {
        gLife[i] = 0;
        dummy.position.set(0, -100, 0);
        dummy.scale.setScalar(0);
        dummy.updateMatrix();
        grains.setMatrixAt(i, dummy.matrix);
        continue;
      }

      gVelY[i] -= GRAVITY * dt;
      gPosX[i] += gVelX[i] * dt;
      gPosY[i] += gVelY[i] * dt;
      gPosZ[i] += gVelZ[i] * dt;

      const floorY = groundHeight(gPosX[i], gPosZ[i]) + 0.02;
      if (gPosY[i] < floorY) {
        gPosY[i] = floorY;
        gVelY[i] = -gVelY[i] * 0.15;
        gVelX[i] *= 0.4;
        gVelZ[i] *= 0.4;
      }

      gRotX[i] += dt * 7;
      gRotY[i] += dt * 5;
      const t = gAge[i] / gLife[i];
      const s = gScale[i] * (t < 0.7 ? 1 : (1 - t) / 0.3);

      dummy.position.set(gPosX[i], gPosY[i], gPosZ[i]);
      dummy.rotation.set(gRotX[i], gRotY[i], 0);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      grains.setMatrixAt(i, dummy.matrix);
    }
    if (anyChanged) grains.instanceMatrix.needsUpdate = true;
  }

  // --- Active dirty bounds for terrain mesh ---
  let hasActive = false;
  let ax0 = 0, ax1 = -1, az0 = 0, az1 = -1;
  let lastMeshX = NaN, lastMeshZ = NaN;

  // --- Active dirty bounds for high-res trail texture ---
  let hasTrail = false;
  let tx0 = 0, tx1 = -1, ty0 = 0, ty1 = -1;
  let prevTrailX = NaN, prevTrailZ = NaN;
  let prevPlayerX = NaN, prevPlayerZ = NaN;
  let trailDirty = false;
  let meshDirty = false;
  let acc = 0;

  // height of the deformation field at an arbitrary point (bilinear)
  function displacementAt(x: number, z: number): number {
    if (!hasActive) return 0;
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

  function heightAt(ix: number, iz: number): number {
    const cx = clampCol(ix);
    const cz = clampCol(iz);
    const i = cz * W + cx;
    return baseY[i] + field[i];
  }

  function carveMesh(x: number, z: number): void {
    const reach = SIGMA * (BERM_R + BERM_W * 2.2);
    const nx0 = colOf(x - reach);
    const nx1 = colOf(x + reach);
    const nz0 = colOf(z - reach);
    const nz1 = colOf(z + reach);

    let touched = false;
    for (let iz = nz0; iz <= nz1; iz++) {
      const vz = iz * cell - half;
      const row = iz * W;
      for (let ix = nx0; ix <= nx1; ix++) {
        const i = row + ix;
        const mask = sandMask[i];
        if (mask <= 0) continue;

        const vx = ix * cell - half;
        const t = Math.hypot(vx - x, vz - z) / SIGMA;
        if (t > BERM_R + BERM_W * 2.2) continue;

        const trough = -DEPTH * Math.exp(-t * t);
        const br = (t - BERM_R) / BERM_W;
        const berm = MAX_BERM * Math.exp(-br * br);
        const target = (trough + berm) * mask;

        const cur = field[i];
        let next = cur;
        if (target < 0) {
          next = Math.max(-MAX_DEPTH * mask, Math.min(cur, target));
        } else if (cur >= 0) {
          next = Math.min(MAX_BERM * mask, cur + target * 0.35);
        }
        if (next !== cur) {
          field[i] = next;
          touched = true;
        }
      }
    }

    if (!touched) return;
    if (!hasActive) {
      hasActive = true;
      ax0 = nx0; ax1 = nx1; az0 = nz0; az1 = nz1;
    } else {
      ax0 = Math.min(ax0, nx0); ax1 = Math.max(ax1, nx1);
      az0 = Math.min(az0, nz0); az1 = Math.max(az1, nz1);
    }
    meshDirty = true;
  }

  function stampTrail(wx: number, wz: number): void {
    const cx0 = Math.max(0, Math.floor(((wx - TRAIL_REACH - minX) / oWidth) * (TW - 1)));
    const cx1 = Math.min(TW - 1, Math.ceil(((wx + TRAIL_REACH - minX) / oWidth) * (TW - 1)));
    const cy0 = Math.max(0, Math.floor(((maxZ - (wz + TRAIL_REACH)) / oDepth) * (TH - 1)));
    const cy1 = Math.min(TH - 1, Math.ceil(((maxZ - (wz - TRAIL_REACH)) / oDepth) * (TH - 1)));
    if (cx1 < cx0 || cy1 < cy0) return;

    let touched = false;
    for (let ty = cy0; ty <= cy1; ty++) {
      const pz = maxZ - (ty / (TH - 1)) * oDepth;
      const dz = pz - wz;
      const row = ty * TW;
      for (let tx = cx0; tx <= cx1; tx++) {
        const i = row + tx;
        const mask = trailMask[i];
        if (mask <= 0) continue;

        const px = minX + (tx / (TW - 1)) * oWidth;
        const dist = Math.hypot(px - wx, dz);
        if (dist > TRAIL_REACH) continue;

        // Irregular granular breakup so edges crumble organically instead of a rigid pipe
        const edgeJitter = (hash2(tx, ty, 3) - 0.5) * 0.22
          + (hash2(Math.floor(px * 4), Math.floor(pz * 4), 11) - 0.5) * 0.18;
        const t = Math.max(0, dist / TRAIL_HALF_W + edgeJitter * 0.55);

        const groove = t < 1.0 ? -Math.pow(1 - t * t, 0.75) * (0.9 + hash2(tx, ty, 7) * 0.25) : 0;
        const rt = (t - RIDGE_PEAK_T) / RIDGE_WIDTH_T;
        const clump = 0.75 + hash2(Math.floor(px * 5), Math.floor(pz * 5), 19) * 0.45 + (hash2(tx, ty, 23) - 0.5) * 0.22;
        const ridge = RIDGE_HEIGHT * clump * Math.exp(-rt * rt);
        const target = (groove + ridge) * mask;

        const cur = trailH[i];
        let next = cur;
        if (target < 0) {
          // fresh furrow cuts through old ridges, slightly blending so it feels loose
          next = cur < target ? cur : cur * 0.15 + target * 0.85;
        } else if (cur > -0.22) {
          // push loose sand outward onto the rim without filling deep troughs
          next = Math.max(cur, cur * 0.25 + target * 0.75);
        }
        if (next !== cur) {
          trailH[i] = next;
          touched = true;
        }
      }
    }

    if (!touched) return;
    if (!hasTrail) {
      hasTrail = true;
      tx0 = cx0; tx1 = cx1; ty0 = cy0; ty1 = cy1;
    } else {
      tx0 = Math.min(tx0, cx0); tx1 = Math.max(tx1, cx1);
      ty0 = Math.min(ty0, cy0); ty1 = Math.max(ty1, cy1);
    }
    trailDirty = true;
  }

  function stampTrailSegment(x0: number, z0: number, x1: number, z1: number): void {
    const dist = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.ceil(dist / STAMP_STEP));
    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      stampTrail(x0 + (x1 - x0) * f, z0 + (z1 - z0) * f);
    }
  }

  // Angle-of-repose collapse: steep ridge walls slide downhill into the furrow
  // so fresh sand walls cave in and soften naturally like dry beach sand.
  function slumpTrail(passes: number): void {
    if (!hasTrail) return;
    const px0 = Math.max(1, tx0 - 2);
    const px1 = Math.min(TW - 2, tx1 + 2);
    const py0 = Math.max(1, ty0 - 2);
    const py1 = Math.min(TH - 2, ty1 + 2);
    const diagRepose = REPOSE * 1.414;

    for (let p = 0; p < passes; p++) {
      for (let ty = py0 - 1; ty <= py1 + 1; ty++) {
        const start = ty * TW + px0 - 1;
        trailScratch.set(trailH.subarray(start, ty * TW + px1 + 2), start);
      }

      for (let ty = py0; ty <= py1; ty++) {
        const row = ty * TW;
        for (let tx = px0; tx <= px1; tx++) {
          const i = row + tx;
          if (trailMask[i] <= 0) continue;
          const h = trailScratch[i];

          // Transfer excess slope to lower cardinal and diagonal neighbors
          let delta = 0;
          const dL = trailScratch[i - 1] - h;
          const dR = trailScratch[i + 1] - h;
          const dU = trailScratch[i - TW] - h;
          const dD = trailScratch[i + TW] - h;
          if (Math.abs(dL) > REPOSE) delta += (dL - Math.sign(dL) * REPOSE) * 0.12;
          if (Math.abs(dR) > REPOSE) delta += (dR - Math.sign(dR) * REPOSE) * 0.12;
          if (Math.abs(dU) > REPOSE) delta += (dU - Math.sign(dU) * REPOSE) * 0.12;
          if (Math.abs(dD) > REPOSE) delta += (dD - Math.sign(dD) * REPOSE) * 0.12;

          const dUL = trailScratch[i - TW - 1] - h;
          const dUR = trailScratch[i - TW + 1] - h;
          const dDL = trailScratch[i + TW - 1] - h;
          const dDR = trailScratch[i + TW + 1] - h;
          if (Math.abs(dUL) > diagRepose) delta += (dUL - Math.sign(dUL) * diagRepose) * 0.06;
          if (Math.abs(dUR) > diagRepose) delta += (dUR - Math.sign(dUR) * diagRepose) * 0.06;
          if (Math.abs(dDL) > diagRepose) delta += (dDL - Math.sign(dDL) * diagRepose) * 0.06;
          if (Math.abs(dDR) > diagRepose) delta += (dDR - Math.sign(dDR) * diagRepose) * 0.06;

          trailH[i] = h + delta * SLUMP_RATE;
        }
      }
    }

    tx0 = Math.max(0, tx0 - 1);
    tx1 = Math.min(TW - 1, tx1 + 1);
    ty0 = Math.max(0, ty0 - 1);
    ty1 = Math.min(TH - 1, ty1 + 1);
  }

  function shadeAndDecayTrail(elapsed: number): void {
    if (!hasTrail) return;
    // Continuous subtle collapse as the dry sand settles inward
    slumpTrail(2);

    const decay = Math.exp(-elapsed / FADE_TIME);
    const px0 = Math.max(1, tx0 - 1);
    const px1 = Math.min(TW - 2, tx1 + 1);
    const py0 = Math.max(1, ty0 - 1);
    const py1 = Math.min(TH - 2, ty1 + 1);

    let nx0 = TW, nx1 = -1, ny0 = TH, ny1 = -1;
    for (let ty = py0; ty <= py1; ty++) {
      const row = ty * TW;
      for (let tx = px0; tx <= px1; tx++) {
        const i = row + tx;
        let h = trailH[i];
        if (h !== 0) {
          h *= decay;
          if (Math.abs(h) < TRAIL_EPS) {
            h = 0;
          } else {
            if (tx < nx0) nx0 = tx;
            if (tx > nx1) nx1 = tx;
            if (ty < ny0) ny0 = ty;
            if (ty > ny1) ny1 = ty;
          }
          trailH[i] = h;
        }

        const mask = trailMask[i];
        const k = i * 4;
        if (mask <= 0) {
          trailRGBA[k + 3] = 0;
          continue;
        }

        const dhdx = (trailH[i + 1] - trailH[i - 1]) / (2 * texW);
        // ty increases as world Z decreases
        const dhdz = (trailH[i - TW] - trailH[i + TW]) / (2 * texH);
        const slope = Math.hypot(dhdx, dhdz);

        // Per-texel grain sparkle & broken alpha so disturbed sand reads as loose grains
        const g1 = hash2(tx, ty, 31);
        const g2 = hash2(tx * 2 + 13, ty * 2 + 7, 41);
        const grainDelta = (g1 - 0.5) * 28 + (g2 - 0.5) * 14;
        const alphaBreak = 0.68 + g1 * 0.42;

        const vis = Math.min(1, (Math.abs(h) * 0.78 + slope * 0.48) * mask * alphaBreak);
        if (vis < 0.03) {
          trailRGBA[k + 3] = 0;
          continue;
        }

        // Directional lighting matching the scene's sun, perturbed by micro-grain
        const shadeScale = 0.24;
        let nrmX = -dhdx * shadeScale + (g1 - 0.5) * 0.22;
        let nrmY = 1;
        let nrmZ = -dhdz * shadeScale + (g2 - 0.5) * 0.22;
        const inv = 1 / Math.hypot(nrmX, nrmY, nrmZ);
        nrmX *= inv; nrmY *= inv; nrmZ *= inv;

        const ndl = nrmX * SUN_X + nrmY * SUN_Y + nrmZ * SUN_Z;
        const lightDelta = ndl - SUN_Y;

        // Warm dry beach sand palette (no muddy clay brown)
        let r: number, g: number, b: number;
        if (h < 0) {
          const depthK = Math.min(1, -h);
          r = 198 - 22 * depthK + lightDelta * 125 + grainDelta;
          g = 171 - 24 * depthK + lightDelta * 115 + grainDelta * 0.92;
          b = 122 - 22 * depthK + lightDelta * 90 + grainDelta * 0.78;
        } else {
          r = 246 + lightDelta * 68 + grainDelta;
          g = 226 + lightDelta * 64 + grainDelta * 0.92;
          b = 180 + lightDelta * 56 + grainDelta * 0.8;
        }

        trailRGBA[k] = Math.max(0, Math.min(255, Math.round(r)));
        trailRGBA[k + 1] = Math.max(0, Math.min(255, Math.round(g)));
        trailRGBA[k + 2] = Math.max(0, Math.min(255, Math.round(b)));
        trailRGBA[k + 3] = Math.round(Math.min(0.72, vis * 0.78) * 255);
      }
    }

    trailTex.needsUpdate = true;

    if (nx1 < nx0) {
      hasTrail = false;
      tx0 = 0; tx1 = -1; ty0 = 0; ty1 = -1;
    } else {
      tx0 = nx0; tx1 = nx1; ty0 = ny0; ty1 = ny1;
    }
  }

  function decayMesh(elapsed: number): void {
    if (!hasActive) return;
    const decay = Math.exp(-elapsed / FADE_TIME);
    let nx0 = W, nx1 = -1, nz0 = W, nz1 = -1;

    for (let iz = az0; iz <= az1; iz++) {
      const row = iz * W;
      for (let ix = ax0; ix <= ax1; ix++) {
        const i = row + ix;
        const v = field[i];
        if (v === 0) continue;
        const nv = v * decay;
        if (Math.abs(nv) < EPSILON) {
          field[i] = 0;
        } else {
          field[i] = nv;
          if (ix < nx0) nx0 = ix;
          if (ix > nx1) nx1 = ix;
          if (iz < nz0) nz0 = iz;
          if (iz > nz1) nz1 = iz;
        }
      }
    }

    flushMeshBounds(ax0, ax1, az0, az1);

    if (nx1 < nx0) {
      hasActive = false;
      ax0 = 0; ax1 = -1; az0 = 0; az1 = -1;
    } else {
      ax0 = nx0; ax1 = nx1; az0 = nz0; az1 = nz1;
    }
  }

  function flushMeshBounds(bx0: number, bx1: number, bz0: number, bz1: number): void {
    const px0 = clampCol(bx0 - 1);
    const px1 = clampCol(bx1 + 1);
    const pz0 = clampCol(bz0 - 1);
    const pz1 = clampCol(bz1 + 1);

    posAttr.clearUpdateRanges();
    normalAttr.clearUpdateRanges();
    colorAttr.clearUpdateRanges();

    for (let iz = pz0; iz <= pz1; iz++) {
      const row = iz * W;
      for (let ix = px0; ix <= px1; ix++) {
        const i = row + ix;
        const d = field[i];
        const k = i * 3;
        positions[k + 1] = baseY[i] + d;

        // keep overlay vertex hugging the gently depressed sand
        if (ix >= ox0 && ix <= ox1 && iz >= oz0 && iz <= oz1) {
          const oi = (iz - oz0) * oCols + (ix - ox0);
          oPositions[oi * 3 + 1] = baseY[i] + d + OVERLAY_BIAS;
        }

        const nx = heightAt(ix - 1, iz) - heightAt(ix + 1, iz);
        const ny = 2 * cell;
        const nz = heightAt(ix, iz - 1) - heightAt(ix, iz + 1);
        const inv = 1 / Math.hypot(nx, ny, nz);
        normals[k] = nx * inv;
        normals[k + 1] = ny * inv;
        normals[k + 2] = nz * inv;

        const shade = d < 0 ? Math.min(1, -d / MAX_DEPTH) : 0;
        colors[k] = 1 - shade * 0.1;
        colors[k + 1] = 1 - shade * 0.12;
        colors[k + 2] = 1 - shade * 0.16;
      }
      const start = (row + px0) * 3;
      const count = (px1 - px0 + 1) * 3;
      posAttr.addUpdateRange(start, count);
      normalAttr.addUpdateRange(start, count);
      colorAttr.addUpdateRange(start, count);
    }

    posAttr.needsUpdate = true;
    normalAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
    oPosAttr.needsUpdate = true;
  }

  function update(dt: number, pos: THREE.Vector3): void {
    const onSand = isSand(pos.x, pos.z);

    // track velocity for kicking up sand grains
    let moveX = 0, moveZ = 0, speed = 0;
    if (!Number.isNaN(prevPlayerX) && dt > 0) {
      const dx = pos.x - prevPlayerX;
      const dz = pos.z - prevPlayerZ;
      const dist = Math.hypot(dx, dz);
      speed = dist / dt;
      if (dist > 0.001) {
        moveX = dx / dist;
        moveZ = dz / dist;
      }
    }
    prevPlayerX = pos.x;
    prevPlayerZ = pos.z;

    if (onSand) {
      // continuous high-res dragged groove
      if (Number.isNaN(prevTrailX)) {
        stampTrail(pos.x, pos.z);
      } else if (Math.hypot(pos.x - prevTrailX, pos.z - prevTrailZ) > 0.04) {
        stampTrailSegment(prevTrailX, prevTrailZ, pos.x, pos.z);
      }
      prevTrailX = pos.x;
      prevTrailZ = pos.z;

      // gentle physical terrain depression
      if (Number.isNaN(lastMeshX) || Math.hypot(pos.x - lastMeshX, pos.z - lastMeshZ) > MESH_SPACING) {
        carveMesh(pos.x, pos.z);
        lastMeshX = pos.x;
        lastMeshZ = pos.z;
      }

      // kick up fine sand grains low around the capsule's base while moving
      if (speed > 0.5) {
        grainSpawnAcc += dt * Math.min(60, speed * 9.0);
        const groundY = groundHeight(pos.x, pos.z);
        while (grainSpawnAcc >= 1) {
          grainSpawnAcc -= 1;
          spawnGrain(pos.x, groundY, pos.z, moveX, moveZ);
        }
      }
    } else {
      prevTrailX = NaN;
      prevTrailZ = NaN;
      grainSpawnAcc = 0;
    }

    updateGrains(dt);

    acc += dt;
    if (acc < 1 / REBUILD_HZ) return;
    const elapsed = acc;
    acc = 0;

    if (hasActive || meshDirty) {
      decayMesh(elapsed);
      meshDirty = false;
    }
    if (hasTrail || trailDirty) {
      shadeAndDecayTrail(elapsed);
      trailDirty = false;
    }
  }

  return { update };
}