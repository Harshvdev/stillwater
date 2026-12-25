import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createIsland, updateWetSand } from './island';
import { createWater, updateWater } from './water';
import { createPlayer, updatePlayer } from './player';
import { createSandDeform } from './sandDeform';
import { initInput } from './input';
import { createCamera, updateCamera, resizeCamera } from './camera';

async function makeRenderer(): Promise<WebGPURenderer> {
  const renderer = new WebGPURenderer({ antialias: true });
  try {
    await renderer.init();
  } catch {
    const fallback = new WebGPURenderer({ antialias: true, forceWebGL: true });
    await fallback.init();
    return fallback;
  }
  return renderer;
}

async function main() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a6fa8);
  scene.fog = new THREE.Fog(0x1a6fa8, 140, 320);

  const camera = createCamera();
  const renderer = await makeRenderer();
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  document.body.appendChild(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xbfe8ff, 0x3a5f8a, 1.2));
  const sun = new THREE.DirectionalLight(0xfff2d8, 2.0);
  sun.position.set(30, 50, 10);
  scene.add(sun);

  const island = createIsland();
  scene.add(island);

  const water = createWater();
  scene.add(water);

  const player = createPlayer();
  player.position.set(0, 2.6, 0);
  scene.add(player);

  const sand = createSandDeform(island, scene);

  initInput();

  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight);
    resizeCamera(camera);
  });

  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    updatePlayer(player, dt);
    sand.update(dt, player.position);
    updateWater(water, t);
    updateWetSand(dt, t);
    updateCamera(camera, player.position);
    renderer.render(scene, camera);
  });
}

main();
