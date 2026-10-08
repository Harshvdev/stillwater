import * as THREE from 'three';
import { groundHeight, surfaceHeight } from './island';

const LIFE = 6.0; // seconds a mark stays visible
const WIDTH = 1.0; // a little wider than the capsule so the mark reads clearly
const SPACING = 0.14; // distance between trail points
const MAX_POINTS = 600;

interface TrailPoint {
  x: number;
  z: number;
  age: number;
  brk: boolean; // strip break (player left the sand)
}

const points: TrailPoint[] = [];

// per-point ribbon vertices, expanded into triangles below
const scratch = new Float32Array(MAX_POINTS * 2 * 3);
const scratchColor = new Float32Array(MAX_POINTS * 2 * 3);

// non-indexed geometry: 6 vertices per quad
const MAX_VERTS = (MAX_POINTS - 1) * 6;
const positions = new Float32Array(MAX_VERTS * 3);
const colors = new Float32Array(MAX_VERTS * 3);

const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
geo.setAttribute('color', new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));

// multiply blending: the vertex color darkens the sand, and fading the color back
// toward white makes an old mark disappear without needing per-vertex alpha
// (WebGPURenderer does not render RGBA vertex colors reliably here).
const mat = new THREE.MeshBasicMaterial({
  vertexColors: true,
  blending: THREE.MultiplyBlending,
  premultipliedAlpha: true,
  depthWrite: false,
  side: THREE.DoubleSide,
});

const mesh = new THREE.Mesh(geo, mat);
mesh.frustumCulled = false;
mesh.renderOrder = 2;

export function createTrail(): THREE.Mesh {
  return mesh;
}

// the terrain texture paints sand with the same test, so the trail uses it too
function onSand(x: number, z: number): boolean {
  const h = groundHeight(x, z);
  return h > 0.15 && h <= 1.15;
}

let lastBroken = false;

export function updateTrail(playerPos: THREE.Vector3, dt: number): void {
  for (const p of points) p.age += dt;
  while (points.length > 0 && points[0].age > LIFE) points.shift();
  if (points.length > MAX_POINTS) points.splice(0, points.length - MAX_POINTS);

  const sand = onSand(playerPos.x, playerPos.z);
  if (sand) {
    const last = points[points.length - 1];
    if (!last || last.brk || Math.hypot(playerPos.x - last.x, playerPos.z - last.z) > SPACING) {
      points.push({ x: playerPos.x, z: playerPos.z, age: 0, brk: false });
    }
    lastBroken = false;
  } else if (!lastBroken && points.length > 0) {
    points.push({ x: playerPos.x, z: playerPos.z, age: 0, brk: true });
    lastBroken = true;
  }

  // ribbon vertices, laid out along the ground the player actually walks on
  const n = points.length;
  const dir = new THREE.Vector2();
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const q = points[Math.min(i + 1, n - 1)];
    const r = points[Math.max(i - 1, 0)];
    dir.set(q.x - r.x, q.z - r.z);
    if (dir.lengthSq() < 1e-8) dir.set(0, 1);
    dir.normalize();
    const px = -dir.y, pz = dir.x;
    const fade = p.brk ? 0 : Math.max(0, 1 - p.age / LIFE);
    const cr = 1 - 0.32 * fade;
    const cg = 1 - 0.42 * fade;
    const cb = 1 - 0.55 * fade;
    for (const s of [-1, 1]) {
      const wx = p.x + px * (WIDTH / 2) * s;
      const wz = p.z + pz * (WIDTH / 2) * s;
      const v = i * 2 + (s < 0 ? 0 : 1);
      scratch[v * 3] = wx;
      scratch[v * 3 + 1] = surfaceHeight(wx, wz) + 0.06;
      scratch[v * 3 + 2] = wz;
      scratchColor[v * 3] = cr;
      scratchColor[v * 3 + 1] = cg;
      scratchColor[v * 3 + 2] = cb;
    }
  }

  // expand into triangles
  let out = 0;
  for (let i = 0; i < n - 1; i++) {
    if (points[i].brk || points[i + 1].brk) continue;
    if (out + 6 > MAX_VERTS) break;
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    for (const v of [a, b, c, b, d, c]) {
      positions[out * 3] = scratch[v * 3];
      positions[out * 3 + 1] = scratch[v * 3 + 1];
      positions[out * 3 + 2] = scratch[v * 3 + 2];
      colors[out * 3] = scratchColor[v * 3];
      colors[out * 3 + 1] = scratchColor[v * 3 + 1];
      colors[out * 3 + 2] = scratchColor[v * 3 + 2];
      out++;
    }
  }

  geo.attributes.position.needsUpdate = true;
  (geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  geo.setDrawRange(0, out);
}