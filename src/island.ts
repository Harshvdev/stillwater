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

// world height of the terrain (island + seabed) at x,z
export function groundHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const theta = Math.atan2(z, x);
  const d = r / coastRadius(theta);

  const grass = 2.6 - 0.9 * smooth(0.0, 0.6, d); // 2.6 -> 1.7
  const sand = 1.7 - 1.35 * smooth(0.6, 1.0, d); // 1.7 -> 0.35
  const seabed = 0.35 - 7.5 * smooth(1.0, 1.8, d); // 0.35 -> -7.15

  if (d < 0.6) return grass;
  if (d < 1.0) return sand;
  return seabed;
}

export function isUnderwater(x: number, z: number): boolean {
  return groundHeight(x, z) < 0;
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

export function createIsland(): THREE.Mesh {
  const size = 260;
  const segs = 160;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = groundHeight(x, z);
    pos.setY(i, h);
    const c = terrainColor(h, x, z);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1 });
  return new THREE.Mesh(geo, mat);
}
