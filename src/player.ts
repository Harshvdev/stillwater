import * as THREE from 'three';
import { groundHeight, sandWeight, surfaceHeight } from './island';
import { getMoveInput } from './input';

const SPEED = 6;
const MAX_STEP = 0.9;
const SAND_SINK = 0.12; // subtle sink into soft sand so the capsule feels heavy & grounded
// Keep resting ground depth at <= 1.35 (~67.5% of the 2.0-tall capsule) so even
// when wave crests rise up the shore, the water stays at or below ~80% height.
const MAX_WATER_DEPTH = 1.35;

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

// Deflection angles used to slide smoothly along curved boundaries without
// teleporting or snapping toward the island center.
const SLIDE_ANGLES = [
  15, -15, 30, -30, 45, -45, 60, -60, 75, -75,
].map((deg) => (deg * Math.PI) / 180);

let yVel = 0;

export function updatePlayer(player: THREE.Group, dt: number): void {
  const input = getMoveInput();
  if (input.x !== 0 || input.y !== 0) {
    const move = new THREE.Vector3();
    move.addScaledVector(RIGHT, input.x);
    move.addScaledVector(FORWARD, input.y);
    const stepLen = SPEED * dt;
    move.normalize().multiplyScalar(stepLen);

    const curH = groundHeight(player.position.x, player.position.z);
    const canMoveTo = (x: number, z: number): boolean => {
      const nextH = groundHeight(x, z);
      // Never step past MAX_WATER_DEPTH; if somehow already deeper, only allow shallower moves.
      if (nextH < -MAX_WATER_DEPTH && nextH < curH) return false;
      // Only enforce step-up blocking on land/shoreline.
      if (-nextH < 0.2 && blockedByStep(player.position.y, x, z)) return false;
      return true;
    };

    const nx = player.position.x + move.x;
    const nz = player.position.z + move.z;
    if (canMoveTo(nx, nz)) {
      player.position.x = nx;
      player.position.z = nz;
    } else {
      // Try progressively wider deflected angles so the player slides smoothly
      // along any curved boundary at a natural reduced speed (zero snapping).
      for (let i = 0; i < SLIDE_ANGLES.length; i++) {
        const a = SLIDE_ANGLES[i];
        const cosA = Math.cos(a);
        const sinA = Math.sin(a);
        const sx = player.position.x + (move.x * cosA - move.z * sinA) * cosA;
        const sz = player.position.z + (move.x * sinA + move.z * cosA) * cosA;
        if (canMoveTo(sx, sz)) {
          player.position.x = sx;
          player.position.z = sz;
          break;
        }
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
