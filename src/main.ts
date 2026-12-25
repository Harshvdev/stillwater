import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createIsland, updateWetSand } from './island';
import { createWater, updateWater, waveControls } from './water';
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

  // temporary wave debug controls (easy to remove later)
  const panel = document.createElement('div');
  panel.style.cssText = [
    'position:fixed', 'top:12px', 'right:12px', 'z-index:10',
    'background:rgba(12,24,36,0.78)', 'color:#e8f2f8', 'padding:10px 12px',
    'border-radius:10px', 'font:12px/1.4 system-ui,sans-serif',
    'display:flex', 'flex-direction:column', 'gap:6px', 'min-width:190px',
    'backdrop-filter:blur(6px)', 'user-select:none',
  ].join(';');
  const addSlider = (label: string, min: number, max: number, step: number, value: number, onChange: (v: number) => void) => {
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;flex-direction:column;gap:2px;';
    const head = document.createElement('span');
    head.style.cssText = 'display:flex;justify-content:space-between;';
    const valEl = document.createElement('span');
    valEl.textContent = value.toFixed(2);
    head.append(label, valEl);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.addEventListener('input', () => {
      const v = parseFloat(input.value);
      valEl.textContent = v.toFixed(2);
      onChange(v);
    });
    row.append(head, input);
    panel.appendChild(row);
    return () => { input.value = String(value); valEl.textContent = value.toFixed(2); onChange(value); };
  };
  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex;gap:6px;margin-bottom:2px;';
  const pauseBtn = document.createElement('button');
  pauseBtn.textContent = 'Pause';
  pauseBtn.style.cssText = 'flex:1;padding:4px 8px;border:0;border-radius:6px;cursor:pointer;background:#2a4f6e;color:#fff;font-size:12px;';
  pauseBtn.onclick = () => {
    waveControls.paused = !waveControls.paused;
    pauseBtn.textContent = waveControls.paused ? 'Resume' : 'Pause';
  };
  const resetBtn = document.createElement('button');
  resetBtn.textContent = 'Reset';
  resetBtn.style.cssText = 'padding:4px 8px;border:0;border-radius:6px;cursor:pointer;background:#1e384f;color:#cfe4f2;font-size:12px;';
  btnRow.append(pauseBtn, resetBtn);
  panel.appendChild(btnRow);
  const rLevel = addSlider('Tide level', -0.5, 0.8, 0.02, waveControls.level, (v) => { waveControls.level = v; });
  const rAmp = addSlider('Wave height', 0, 2.5, 0.05, waveControls.amplitude, (v) => { waveControls.amplitude = v; });
  const rSpeed = addSlider('Wave speed', 0, 3.0, 0.05, waveControls.speed, (v) => { waveControls.speed = v; });
  resetBtn.onclick = () => {
    waveControls.paused = false;
    pauseBtn.textContent = 'Pause';
    rLevel(); rAmp(); rSpeed();
  };
  document.body.appendChild(panel);

  const clock = new THREE.Clock();
  let waveTime = 0;
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.05);
    if (!waveControls.paused) waveTime += dt * waveControls.speed;
    updatePlayer(player, dt);
    sand.update(dt, player.position);
    updateWater(water, waveTime);
    updateWetSand(dt, waveTime);
    updateCamera(camera, player.position);
    renderer.render(scene, camera);
  });
}

main();
