import * as THREE from 'three';
import { groundHeight, surfaceHeight } from './island';
import { getMoveInput } from './input';

const SPEED = 6;
const STOP_DEPTH = 1.0; // half of the player's total height (2.0)
const FOOT_RADIUS = 0.5;
const MAX_STEP = 0.55;

function surfaceYForFeet(x: number, z: number): number {
  let y = surfaceHeight(x, z);
  y = Math.max(y, surfaceHeight(x + FOOT_RADIUS, z));
  y = Math.max(y, surfaceHeight(x - FOOT_RADIUS, z));
  y = Math.max(y, surfaceHeight(x, z + FOOT_RADIUS));
  y = Math.max(y, surfaceHeight(x, z - FOOT_RADIUS));
  y = Math.max(y, surfaceHeight(x + FOOT_RADIUS * 0.7, z + FOOT_RADIUS * 0.7));
  y = Math.max(y, surfaceHeight(x - FOOT_RADIUS * 0.7, z + FOOT_RADIUS * 0.7));
  y = Math.max(y, surfaceHeight(x + FOOT_RADIUS * 0.7, z - FOOT_RADIUS * 0.7));
  y = Math.max(y, surfaceHeight(x - FOOT_RADIUS * 0.7, z - FOOT_RADIUS * 0.7));
  return y;
}

function blockedByStep(fromY: number, toX: number, toZ: number): boolean {
  const toY = surfaceYForFeet(toX, toZ);
  return toY - fromY > MAX_STEP;
}

export function createPlayer(): THREE.Group {
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.5, 1.0, 6, 14),
    new THREE.MeshStandardMaterial({ color: 0xe8564a, roughness: 0.6, flatShading: true })
  );
  body.position.y = 1.0; // feet at group origin
  group.add(body);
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

    const nx = player.position.x + move.x;
    const nz = player.position.z + move.z;

    // water depth at candidate position (water level is y = 0)
    const canOccupy = (x: number, z: number, fromY: number): boolean => {
      const depth = -groundHeight(x, z);
      return depth <= STOP_DEPTH && !blockedByStep(fromY, x, z);
    };

    if (canOccupy(nx, nz, player.position.y)) {
      player.position.x = nx;
      player.position.z = nz;
    } else {
      // try sliding along each axis independently
      const depthX = -groundHeight(player.position.x + move.x, player.position.z);
      if (depthX <= STOP_DEPTH && !blockedByStep(player.position.y, player.position.x + move.x, player.position.z)) {
        player.position.x += move.x;
      }
      const depthZ = -groundHeight(player.position.x, player.position.z + move.z);
      if (depthZ <= STOP_DEPTH && !blockedByStep(player.position.y, player.position.x, player.position.z + move.z)) {
        player.position.z += move.z;
      }
    }

    const targetYaw = Math.atan2(move.x, move.z);
    player.rotation.y += (targetYaw - player.rotation.y) * Math.min(1, dt * 10);
  }

  // smooth vertical follow: critically-damped spring toward the visible surface
  const targetY = surfaceYForFeet(player.position.x, player.position.z);
  const k = 140; // stiffness
  const c = 2 * Math.sqrt(k) * 1.1; // slightly over-damped for low-poly slopes
  yVel += ((targetY - player.position.y) * k - yVel * c) * dt;
  player.position.y += yVel * dt;
}
