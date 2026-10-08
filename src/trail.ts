import * as THREE from 'three';
import { surfaceHeight } from './island';

const LIFE = 6.0; // seconds a mark stays visible
const WIDTH = 0.9; // capsule diameter
const SPACING = 0.18; // distance between trail points
const MAX_POINTS = 600;

interface TrailPoint {
  x: number;
  z: number;
  age: number;
  brk: boolean; // strip break (player left the sand)
}

const points: TrailPoint[] = [];

const MAX_VERTS = MAX_POINTS * 2;
const positions = new Float32Array(MAX_VERTS * 3);
const indices = new Uint16Array((MAX_POINTS - 1) * 6);

const colors = new Float32Array(MAX_VERTS * 3);

const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
geo.setAttribute('color', new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));
geo.setIndex(new THREE.BufferAttribute(indices, 1).setUsage(THREE.DynamicDrawUsage));

// multiply blending: the vertex color darkens the sand, and fading the color
// back toward white makes an old mark disappear without touching alpha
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

function onSand(x: number, z: number): boolean {
  const h = surfaceHeight(x, z);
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

  // rebuild ribbon
  let vi = 0;
  let ii = 0;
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
    const cr = 1 - 0.48 * fade;
    const cg = 1 - 0.62 * fade;
    const cb = 1 - 0.8 * fade;
    for (const s of [-1, 1]) {
      const wx = p.x + px * (WIDTH / 2) * s;
      const wz = p.z + pz * (WIDTH / 2) * s;
      positions[vi * 3] = wx;
      positions[vi * 3 + 1] = surfaceHeight(wx, wz) + 0.08;
      positions[vi * 3 + 2] = wz;
      colors[vi * 3] = cr;
      colors[vi * 3 + 1] = cg;
      colors[vi * 3 + 2] = cb;
      vi++;
    }
  }
  for (let i = 0; i < n - 1; i++) {
    if (points[i].brk || points[i + 1].brk) continue;
    const a = i * 2, b = i * 2 + 1, c = i * 2 + 2, d = i * 2 + 3;
    indices[ii++] = a; indices[ii++] = b; indices[ii++] = c;
    indices[ii++] = b; indices[ii++] = d; indices[ii++] = c;
  }
  geo.attributes.position.needsUpdate = true;
  (geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  (geo.index as THREE.BufferAttribute).needsUpdate = true;
  geo.setDrawRange(0, ii);
}
