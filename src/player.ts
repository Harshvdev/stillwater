import * as THREE from 'three';
import { groundHeight } from './island';
import { getMoveInput } from './input';

const SPEED = 6;
const STOP_DEPTH = 1.0; // half of the player's total height (2.0)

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
    const depth = -groundHeight(nx, nz);
    if (depth <= STOP_DEPTH) {
      player.position.x = nx;
      player.position.z = nz;
    } else {
      // try sliding along each axis independently
      const depthX = -groundHeight(player.position.x + move.x, player.position.z);
      if (depthX <= STOP_DEPTH) player.position.x += move.x;
      const depthZ = -groundHeight(player.position.x, player.position.z + move.z);
      if (depthZ <= STOP_DEPTH) player.position.z += move.z;
    }

    const targetYaw = Math.atan2(move.x, move.z);
    player.rotation.y += (targetYaw - player.rotation.y) * Math.min(1, dt * 10);
  }

  // smooth vertical follow: critically-damped spring toward the terrain height
  const targetY = groundHeight(player.position.x, player.position.z);
  const k = 90; // stiffness
  const c = 2 * Math.sqrt(k); // critical damping
  yVel += ((targetY - player.position.y) * k - yVel * c) * dt;
  player.position.y += yVel * dt;
}
