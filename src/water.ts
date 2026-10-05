import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  Fn, uniform, texture, positionLocal, positionWorld, vec2, vec3, vec4,
  sin, cos, mix, smoothstep, clamp, floor, fract, sqrt, dot, step, select, Discard,
} from 'three/tsl';
import { groundHeight } from './island';

const TEX_SIZE = 256;
const WORLD = 260;

function createDepthTexture(): THREE.DataTexture {
  const data = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);
  for (let j = 0; j < TEX_SIZE; j++) {
    for (let i = 0; i < TEX_SIZE; i++) {
      const x = (i / (TEX_SIZE - 1)) * WORLD - WORLD / 2;
      const z = (j / (TEX_SIZE - 1)) * WORLD - WORLD / 2;
      const h = groundHeight(x, z);
      const k = (j * TEX_SIZE + i) * 4;
      data[k] = Math.round(THREE.MathUtils.clamp((h + 8) / 16, 0, 1) * 255);
      data[k + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, TEX_SIZE, TEX_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// --- replicated from references/water-reference.html ---
const hash = (p: any) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
const hash2 = (p: any) => vec2(hash(p), hash(p.add(19.7)));
const vnoise = (p: any) => {
  const i: any = floor(p);
  const f: any = fract(p);
  const u: any = f.mul(f).mul(f.mul(-2).add(3));
  return mix(
    mix(hash(i), hash(i.add(vec2(1, 0))), u.x),
    mix(hash(i.add(vec2(0, 1))), hash(i.add(vec2(1, 1))), u.x),
    u.y
  );
};

const vor = (P: any, tm: any) => {
  const id = floor(P);
  const f = fract(P);
  let a: any = 9.0;
  let b: any = 9.0;
  let c: any = 9.0;
  let cid: any = 0.0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const g = vec2(i, j);
      let o: any = hash2(id.add(g));
      o = o.mul(6.2831).add(tm).sin().mul(0.46).add(0.5);
      const r = g.add(o).sub(f);
      const dd = dot(r, r);
      const lt = dd.lessThan(a);
      const lb = dd.lessThan(b);
      const lc = dd.lessThan(c);
      c = select(lt, b, select(lb, b, select(lc, dd, c)));
      b = select(lt, a, select(lb, dd, b));
      a = select(lt, dd, a);
      cid = select(lt, hash(id.add(g)), cid);
    }
  }
  return vec4(sqrt(a), sqrt(b), sqrt(c), cid);
};

export function createWater(): THREE.Mesh {
  const depthTex = createDepthTexture();
  (window as any).__depthTex = depthTex;
  (window as any).__groundHeight = groundHeight;
  const uTime = uniform(0);

  const mat = new MeshBasicNodeMaterial();
  mat.transparent = true;
  mat.depthWrite = false;

  const bedDepth = Fn(() =>
    texture(
      depthTex,
      positionWorld.xz.add(WORLD / 2).div(WORLD).clamp(0.001, 0.999)
    ).r.mul(16).sub(8).negate()
  )();

  // vertex-stage wave flatten must use an attribute-based lookup, not the positionWorld varying
  const bedDepthLocal = Fn(() =>
    texture(
      depthTex,
      positionLocal.xz.mul(1.0 / WORLD).add(0.5).clamp(0.001, 0.999)
    ).r.mul(16).sub(8).negate()
  )();

  // gentle swell, flattened near the shore
  const swell = sin(positionWorld.x.mul(0.35).add(uTime.mul(1.3))).mul(0.5)
    .add(cos(positionWorld.z.mul(0.3).add(uTime.mul(1.7))).mul(0.5));
  mat.positionNode = positionLocal.add(
    vec3(0, swell.mul(0.08).mul(smoothstep(0, 1.2, bedDepthLocal)), 0)
  );

  mat.colorNode = Fn(() => {
    const d = bedDepth;
    // depth ramp: 0 = deep offshore, 1 = at the sandline
    let w = clamp(d.div(7.0).oneMinus(), 0, 1);
    const q0 = positionWorld.xz.mul(1.0 / 18);
    const wp = vec2(
      vnoise(q0.mul(2.5).add(vec2(uTime.mul(0.04), 0))),
      vnoise(q0.mul(2.5).add(vec2(9, 0)).sub(vec2(uTime.mul(0.04), 0)))
    ).sub(0.5);
    const q = q0.add(wp.mul(0.14));
    w = clamp(
      w.add(vnoise(q.mul(3).add(vec2(uTime.mul(0.08), 0))).sub(0.5).mul(0.05))
        .add(sin(q.y.mul(9).add(uTime.mul(0.6))).mul(0.015)),
      0, 1
    );

    const A = vor(q.mul(5.5), uTime.mul(0.22));
    const B = vor(q.mul(12).add(3), uTime.mul(0.35));
    const C = vor(q.mul(22).add(7), uTime.mul(0.55));

    const deep = vec3(0.02, 0.3, 0.68);
    const mid = vec3(0.04, 0.5, 0.8);
    const teal = vec3(0.08, 0.7, 0.8);
    const aqua = vec3(0.42, 0.87, 0.8);
    const pale = vec3(0.8, 0.92, 0.72);

    let col = mix(deep, mid, smoothstep(0, 0.3, w));
    col = mix(col, teal, smoothstep(0.3, 0.55, w));
    col = mix(col, aqua, smoothstep(0.55, 0.82, w));
    col = mix(col, pale, smoothstep(0.85, 1.05, w).mul(0.8));

    // big overlapping cells
    col = col.mul(A.w.mul(0.34).add(0.8));
    col = col.mul(
      smoothstep(0, 0.22, A.y.sub(A.x)).oneMinus().mul(w.mul(-0.5).add(1)).mul(-0.22).add(1)
    );
    col = col.mul(B.w.mul(0.16).add(0.92));
    col = col.add(B.x.mul(1.3).oneMinus().mul(0.05));
    col = col.mul(
      smoothstep(0, 0.18, B.y.sub(B.x)).oneMinus().mul(w.mul(0.4).add(0.4)).mul(0.1).add(1)
    );

    // caustic web
    const web = smoothstep(0, 0.1, C.y.sub(C.x)).oneMinus().add(
      smoothstep(0, 0.08, B.y.sub(B.x)).oneMinus().mul(0.6)
    );
    col = col.add(
      vec3(0.75, 0.97, 0.88).mul(web).mul(smoothstep(0.25, 0.95, w).mul(0.42).add(0.04))
    );
    col = col.add(
      sin(q.x.mul(40).add(q.y.mul(20)).add(uTime.mul(1.4)).add(vnoise(q.mul(9)).mul(7)))
        .mul(0.06)
        .mul(smoothstep(0.3, 0.9, w))
    );

    // foam fronts marching toward shallow
    const p = w.mul(4.6).sub(uTime.mul(0.07)).add(vnoise(q.mul(4)).sub(0.5).mul(0.6));
    const fi = fract(p);
    const band = smoothstep(0, 0.05, fi).mul(smoothstep(0.05, 0.34, fi).oneMinus());
    const on = smoothstep(0.08, 0.35, w).mul(smoothstep(0.92, 1.0, w).oneMinus());
    const lace = smoothstep(0.02, 0.16, C.y.sub(C.x)).oneMinus().add(
      smoothstep(0.02, 0.12, B.y.sub(B.x)).oneMinus().mul(0.7)
    );
    const blob = smoothstep(0.5, 0.7, vnoise(q.mul(30).add(uTime.mul(0.2))));
    let foam = band.mul(on)
      .mul(lace.mul(0.9).add(blob.mul(0.5)).clamp(0, 1))
      .mul(smoothstep(0.2, 0.5, vnoise(q.mul(7).add(floor(p).mul(3.1)))));
    foam = foam.add(
      smoothstep(0, 0.03, fi).oneMinus().mul(on).mul(0.5)
        .mul(smoothstep(0.3, 0.6, vnoise(q.mul(10).add(floor(p).mul(5)))))
    );

    // sparkles at cell vertices in deeper water
    const sp = smoothstep(0, 0.05, C.z.sub(C.x)).oneMinus()
      .mul(step(0.55, hash(floor(q.mul(22).add(7)))))
      .mul(smoothstep(0, 0.3, band.add(0.15)))
      .mul(smoothstep(0.2, 0.7, w).oneMinus());

    const foamMask = clamp(foam.add(sp), 0, 1);
    col = mix(col, vec3(1, 1, 1), foamMask);

    let alpha = mix(0.75, 0.98, smoothstep(0, 2, d));
    alpha = mix(alpha, 1.0, foamMask);

    return vec4(col, alpha);
  })();

  const geo = new THREE.PlaneGeometry(520, 520, 64, 64);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.uTime = uTime;
  return mesh;
}

export function updateWater(water: THREE.Mesh, t: number): void {
  (water.userData.uTime as { value: number }).value = t;
}
