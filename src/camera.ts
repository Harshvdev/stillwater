import * as THREE from 'three';

let frustum = 44;
const MIN_FRUSTUM = 12;
const MAX_FRUSTUM = 60;
let targetFrustum = 44;

export function createCamera(): THREE.OrthographicCamera {
  const aspect = window.innerWidth / window.innerHeight;
  const cam = new THREE.OrthographicCamera(
    (-frustum * aspect) / 2, (frustum * aspect) / 2, frustum / 2, -frustum / 2, 0.1, 400
  );
  cam.position.set(30, 30, 30);
  cam.lookAt(0, 0, 0);
  (window as any).__setFrustum = (v: number) => { targetFrustum = v; };
  window.addEventListener('wheel', (e) => {
    targetFrustum = THREE.MathUtils.clamp(
      targetFrustum * (1 + Math.sign(e.deltaY) * 0.1), MIN_FRUSTUM, MAX_FRUSTUM
    );
  }, { passive: true });
  return cam;
}

export function updateCamera(cam: THREE.OrthographicCamera, target: THREE.Vector3): void {
  const desired = new THREE.Vector3(target.x + 30, 30, target.z + 30);
  cam.position.lerp(desired, 0.08);
  cam.lookAt(cam.position.x - 30, 0, cam.position.z - 30);

  frustum += (targetFrustum - frustum) * 0.12;
  const aspect = window.innerWidth / window.innerHeight;
  cam.left = (-frustum * aspect) / 2;
  cam.right = (frustum * aspect) / 2;
  cam.top = frustum / 2;
  cam.bottom = -frustum / 2;
  cam.updateProjectionMatrix();
}

export function resizeCamera(cam: THREE.OrthographicCamera): void {
  const aspect = window.innerWidth / window.innerHeight;
  cam.left = (-frustum * aspect) / 2;
  cam.right = (frustum * aspect) / 2;
  cam.top = frustum / 2;
  cam.bottom = -frustum / 2;
  cam.updateProjectionMatrix();
}
