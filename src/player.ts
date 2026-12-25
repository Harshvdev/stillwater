import * as THREE from 'three';
import { ISLAND_BOUNDS, sandWeight, surfaceHeight } from './island';
import { getMoveInput } from './input';

const SPEED = 6;
const MAX_STEP = 0.9;
const SAND_SINK = 0.12; // subtle sink into soft sand so the capsule feels heavy & grounded

// Smooth oval deep-water movement boundary around the island so the player
// glides smoothly along a clean curve instead of snagging on coastline notches.
const BOUND_CX = (ISLAND_BOUNDS.minX + ISLAND_BOUNDS.maxX) * 0.5;
const BOUND_CZ = (ISLAND_BOUNDS.minZ + ISLAND_BOUNDS.maxZ) * 0.5;
const BOUND_RX = (ISLAND_BOUNDS.maxX - ISLAND_BOUNDS.minX) * 0.5 - 6;
const BOUND_RZ = (ISLAND_BOUNDS.maxZ - ISLAND_BOUNDS.minZ) * 0.5 - 6;

function clampToOceanBoundary(x: number, z: number): [number, number] {
  const dx = x - BOUND_CX;
  const dz = z - BOUND_CZ;
  const norm = Math.hypot(dx / BOUND_RX, dz / BOUND_RZ);
  if (norm > 1) {
    return [BOUND_CX + dx / norm, BOUND_CZ + dz / norm];
  }
  return [x, z];
}

// Ground to the exact surface directly under the capsule center (taking the
// max across a wide ring perched the capsule on slope lips and made it float).
function surfaceYForFeet(x: number, z: number): number {
  return surfaceHeight(x, z);
}

function blockedByStep(fromY: number, toX: number, toZ: number): boolean {
  const toY = surfaceYForFeet(toX, toZ);
  return toY - fromY > MAX_STEP;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const S = 128;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(S / 2, S / 2, S * 0.06, S / 2, S / 2, S * 0.48);
  g.addColorStop(0, 'rgba(38, 28, 16, 0.52)');
  g.addColorStop(0.55, 'rgba(38, 28, 16, 0.24)');
  g.addColorStop(1, 'rgba(38, 28, 16, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createPlayer(): THREE.Group {
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.5, 1.0, 6, 14),
    new THREE.MeshStandardMaterial({ color: 0xe8564a, roughness: 0.6, flatShading: true })
  );
  body.position.y = 1.0; // feet at group origin
  group.add(body);

  const shadowGeo = new THREE.PlaneGeometry(1.55, 1.55);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: createContactShadowTexture(),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const shadow = new THREE.Mesh(shadowGeo, shadowMat);
  shadow.name = 'contactShadow';
  shadow.position.y = 0.03;
  shadow.renderOrder = 3;
  group.add(shadow);

  return group;
}

// forward/right directions in world space for the isometric camera
const FORWARD = new THREE.Vector3(-1, 0, -1).normalize();
const RIGHT = new THREE.Vector3(1, 0, -1).normalize();

let yVel = 0;

export function updatePlayer(player: THREE.Group, dt: number): void {
  const input = getMoveInput();
  if (input.x !== 0 || input.y !== 0) {
    const move = new THREE.Vector3();
    move.addScaledVector(RIGHT, input.x);
    move.addScaledVector(FORWARD, input.y);
    move.normalize().multiplyScalar(SPEED * dt);

    const [nx, nz] = clampToOceanBoundary(
      player.position.x + move.x,
      player.position.z + move.z
    );

    if (!blockedByStep(player.position.y, nx, nz)) {
      player.position.x = nx;
      player.position.z = nz;
    } else {
      // Fallback: try each axis independently, still clamped to the smooth oval
      const [tx, tz] = clampToOceanBoundary(player.position.x + move.x, player.position.z);
      if (!blockedByStep(player.position.y, tx, tz)) {
        player.position.x = tx;
        player.position.z = tz;
      }
      const [ux, uz] = clampToOceanBoundary(player.position.x, player.position.z + move.z);
      if (!blockedByStep(player.position.y, ux, uz)) {
        player.position.x = ux;
        player.position.z = uz;
      }
    }

    const targetYaw = Math.atan2(move.x, move.z);
    player.rotation.y += (targetYaw - player.rotation.y) * Math.min(1, dt * 10);
  }

  // smooth vertical follow: critically-damped spring toward the ground center,
  // dipping slightly deeper when standing in soft sand
  const groundY = surfaceYForFeet(player.position.x, player.position.z);
  const sink = SAND_SINK * sandWeight(player.position.x, player.position.z);
  const targetY = groundY - sink;
  const k = 160; // slightly firmer stiffness for crisp ground contact
  const c = 2 * Math.sqrt(k) * 1.1; // over-damped so it never bounces
  yVel += ((targetY - player.position.y) * k - yVel * c) * dt;
  player.position.y += yVel * dt;

  // keep the contact shadow hugging the visible ground right around the base
  const shadow = player.getObjectByName('contactShadow');
  if (shadow) {
    shadow.position.y = groundY - player.position.y + 0.03;
  }
}
