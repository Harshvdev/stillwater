import * as THREE from 'three';
import {
  VOXEL, GRID, REGION_HALF, levelAtWorld, cellX, cellZ, voxelMaterial,
} from './island';
import { PALETTE } from './palette';
import { treeLocations } from './trees';
import { CAMPFIRE_X, CAMPFIRE_Z, CAMPFIRE_CLEARING } from './constants';

/**
 * Rain puddles.
 *
 * The island has no basins. It is a flat grass plateau with one-block terraces,
 * a narrow beach and a stepped seabed, so there is no hollow anywhere for water
 * to collect in. A puddle therefore cannot be found by looking for low ground -
 * it has to be authored onto ground that is flat enough to hold a sheet of water
 * without the sheet hanging off a step.
 *
 * So the puddles are a fixed set, chosen once at startup from a fixed seed. They
 * are the island's low spots in the fiction; the implementation is a set of
 * blob masks stamped onto cells whose eight neighbours all share their level.
 * The set is deterministic so the same puddles come back every time it rains -
 * the island does not rearrange itself between showers, and anything tuned by
 * eye stays tuned.
 *
 * THE WATER IS A SHEET, NOT A VOLUME
 *
 * Every puddle carries an authored depth (0.05 to 0.16 units). That depth is not
 * geometry: digging a voxel out of the terrain would change collision, step
 * height and the baked mesh, all for a depression a sixth of a block deep. The
 * depth is used for exactly the two things it can honestly affect - how opaque
 * and how blue the sheet is, and how hard a raindrop splashes when it lands in
 * it. A shallow film is nearly clear and barely dimples; a deep one is a proper
 * pool and throws a visible ring.
 *
 * THE RIM IS PART OF THE READ
 *
 * A pale sheet of water lying straight on pale grass reads as a decal. The wet
 * rim around it is what makes it a depression: a one-cell band of dark, damp
 * ground drawn at low alpha over the terrain's own texture, so the grass grain
 * still shows through it. It is a blend rather than a repaint, which is why one
 * colour can sit on both grass and sand without looking wrong on one of them.
 */

// ---------------------------------------------------------------- templates
//
// A dozen and a half cells is about the size of the biggest of these, and the
// shapes are deliberately few and small: a puddle is read at a glance as "a
// blob", and a dozen silhouettes would not be told apart at the default zoom
// anyway. What sells variety here is rotation and mirroring, which turn eight
// shapes into sixty-four without another line of geometry. The cell counts are
// in the comments so the depth and splash maths that reads `area` has something
// concrete to be checked against.
const TEMPLATES: readonly (readonly string[])[] = [
  // round, 5x5, 21 cells
  [
    '.###.',
    '#####',
    '#####',
    '#####',
    '.###.',
  ],
  // oblong, 6x3, 18 cells
  [
    '######',
    '######',
    '######',
  ],
  // splatter, 5x5, 15 cells
  [
    '.##..',
    '####.',
    '.###.',
    '####.',
    '.##..',
  ],
  // L, 5x5, 16 cells
  [
    '##...',
    '##...',
    '##...',
    '#####',
    '#####',
  ],
  // small round, 3x5, 11 cells
  [
    '.###.',
    '#####',
    '.###.',
  ],
  // small oblong, 4x2, 8 cells
  [
    '####',
    '####',
  ],
  // small splatter, 4x3, 8 cells
  [
    '.##.',
    '####',
    '.##.',
  ],
  // small L, 3x3, 7 cells
  [
    '##.',
    '##.',
    '###',
  ],
];

// How many puddles to aim for. The brief asked for "some places of the land",
// and the count is the difference between weather and a flooded meadow: a dozen
// and a half reads as a shower that has passed over, three dozen reads as a
// swamp.
const TARGET_MIN = 12;
const TARGET_MAX = 18;

// A two-cell gap between puddles. One cell and their rims merge into a single
// bigger puddle, which is fine in reality but destroys the count and the sense
// that these are separate low spots.
const MIN_GAP = 2;

// How far out from the middle of the island a puddle may be placed. The island
// continues well past this, but the camera spends its time near the middle and
// a puddle at the far coast would almost never be seen.
const MAX_RADIUS = 55;

// Depth range, in world units. A puddle is never deeper than a sixth of a block
// - these are puddles, not ponds - and never a film so thin that the depth term
// in the splash has nothing to say.
const MIN_DEPTH = 0.05;
const MAX_DEPTH = 0.16;

// --------------------------------------------------------------- generation

interface Puddle {
  id: number;
  cx: number;
  cz: number;
  area: number;
  depth: number;
  /** Colour and base opacity are per puddle, so one puddle is one sheet. */
  color: THREE.Color;
  alpha: number;
  cells: { x: number; z: number; y: number }[];
}

const _c = new THREE.Color();

// Deterministic per-puddle variation. The seed is fixed, so the island's puddles
// are the same on every load and every shower.
let seed = 0x51ee7;
const rnd = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

function cellIndex(i: number, j: number): number {
  return j * GRID + i;
}

function worldCell(x: number, z: number): { i: number; j: number } | null {
  const i = Math.floor((x + REGION_HALF) / VOXEL);
  const j = Math.floor((z + REGION_HALF) / VOXEL);
  if (i < 0 || j < 0 || i >= GRID || j >= GRID) return null;
  return { i, j };
}

/**
 * Is this cell flat, dry land that a puddle may sit on?
 *
 * All eight neighbours must be at the same level. Four would let a puddle hang
 * over the outer corner of a terrace; eight is the smallest test that keeps the
 * entire sheet on one plane. Level 0 is the wet shelf at the waterline and is
 * excluded - a puddle there would be indistinguishable from the sea, and the
 * block is already flush with it.
 */
function flatDryCell(i: number, j: number): boolean {
  const x = cellX(i);
  const z = cellZ(j);
  const level = levelAtWorld(x, z);
  if (level < 1 || level > 3) return false;
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= GRID || nj >= GRID) return false;
      if (levelAtWorld(cellX(ni), cellZ(nj)) !== level) return false;
    }
  }
  return true;
}

function nearProp(x: number, z: number): boolean {
  // The campfire clearing, plus a margin: a puddle lapping at the fire is a
  // different feature (and a bad one - rain would put it out).
  const cf = Math.hypot(x - CAMPFIRE_X, z - CAMPFIRE_Z);
  if (cf < CAMPFIRE_CLEARING + 3.2) return true;

  // Trunks. The canopy above is not a problem - a puddle under a tree is
  // plausible - but a trunk standing in the middle of one is not.
  for (const t of treeLocations) {
    if (Math.abs(x - t.x) < 1.4 && Math.abs(z - t.z) < 1.4) return true;
  }

  // The player's spawn. Not for any physical reason, but because the first thing
  // the game shows should not be the player standing in a puddle.
  if (Math.hypot(x - (CAMPFIRE_X + 2.6), z - (CAMPFIRE_Z - 1.6)) < 2.5) return true;

  return false;
}

/** Rotate and mirror a template. */
function transform(
  tpl: readonly string[], quarter: number, mirror: boolean
): { w: number; h: number; cells: { dx: number; dz: number }[] } {
  let cells = tpl.map((row, dz) =>
    [...row].map((ch, dx) => ({ dx, dz, on: ch === '#' }))
  );
  if (mirror) cells = cells.map((row) => [...row].reverse());
  for (let n = 0; n < quarter; n++) {
    // Rotate 90 degrees clockwise: new (x, z) = (h - 1 - z, x) of the old.
    const h = cells.length;
    const w = cells[0].length;
    const out: { dx: number; dz: number; on: boolean }[][] = [];
    for (let z = 0; z < w; z++) {
      const row: { dx: number; dz: number; on: boolean }[] = [];
      for (let x = 0; x < h; x++) {
        row.push({ dx: x, dz: z, on: cells[h - 1 - x][z].on });
      }
      out.push(row);
    }
    cells = out;
  }
  const h = cells.length;
  const w = cells[0].length;
  const out: { dx: number; dz: number }[] = [];
  for (let z = 0; z < h; z++) {
    for (let x = 0; x < w; x++) {
      if (cells[z][x].on) out.push({ dx: x, dz: z });
    }
  }
  return { w, h, cells: out };
}

// ------------------------------------------------------------------- system

export interface PuddleHit {
  depth: number;
  area: number;
  /** World height of the water sheet, which is where a drop lands. */
  y: number;
}

export interface PuddleSystem {
  group: THREE.Group;
  /** The puddle covering this world point, or null. One array lookup. */
  at(x: number, z: number): PuddleHit | null;
  /** How wet the ground is, 0..1. Drives both the sheet and the rim. */
  setWet(value: number): void;
  readonly wet: number;
  readonly count: number;
  /**
   * Where the puddles are and how big they are.
   *
   * Not read by the game - the placement is fixed and the rain asks `at()` for
   * the one cell it is landing on. It exists so the test pass can put the camera
   * on a known puddle instead of walking the island looking for one.
   */
  readonly centers: readonly { x: number; z: number; area: number; depth: number }[];
  update(): void;
}

export function createPuddles(): PuddleSystem {
  const group = new THREE.Group();
  const puddles: Puddle[] = [];
  // 0 = no puddle, otherwise puddle id + 1. A Uint8Array is enough for 18
  // puddles and makes the per-drop lookup a single index rather than a search.
  const grid = new Uint8Array(GRID * GRID);

  // Cell centres in a bounded region, shuffled deterministically. The shuffle is
  // what makes the placement look scattered instead of starting at the top-left
  // corner of the map and walking.
  const candidates: { i: number; j: number; x: number; z: number }[] = [];
  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      const x = cellX(i);
      const z = cellZ(j);
      if (Math.hypot(x, z) > MAX_RADIUS) continue;
      if (!flatDryCell(i, j)) continue;
      if (nearProp(x, z)) continue;
      candidates.push({ i, j, x, z });
    }
  }
  for (let k = candidates.length - 1; k > 0; k--) {
    const r = Math.floor(rnd() * (k + 1));
    const tmp = candidates[k];
    candidates[k] = candidates[r];
    candidates[r] = tmp;
  }

  const target = TARGET_MIN + Math.floor(rnd() * (TARGET_MAX - TARGET_MIN + 1));
  // Occupied cells plus a margin, so templates cannot touch.
  const taken = new Uint8Array(GRID * GRID);

  const markTaken = (i: number, j: number, r: number): void => {
    for (let dj = -r; dj <= r; dj++) {
      for (let di = -r; di <= r; di++) {
        const ni = i + di;
        const nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= GRID || nj >= GRID) continue;
        taken[cellIndex(ni, nj)] = 1;
      }
    }
  };

  for (const cand of candidates) {
    if (puddles.length >= target) break;
    if (taken[cellIndex(cand.i, cand.j)]) continue;

    // Try a handful of orientations at this cell. The first that fits wins;
    // there is no reason to search for a better one, and trying every rotation
    // of every template would make the set look curated rather than scattered.
    let placed: { tpl: { w: number; h: number; cells: { dx: number; dz: number }[] }; ox: number; oz: number } | null = null;
    for (let attempt = 0; attempt < 5 && !placed; attempt++) {
      const tpl = TEMPLATES[Math.floor(rnd() * TEMPLATES.length)];
      const t = transform(tpl, Math.floor(rnd() * 4), rnd() < 0.5);
      const ox = cand.i - Math.floor(t.w / 2);
      const oz = cand.j - Math.floor(t.h / 2);

      let ok = true;
      for (const c of t.cells) {
        const ni = ox + c.dx;
        const nj = oz + c.dz;
        if (ni < 0 || nj < 0 || ni >= GRID || nj >= GRID) { ok = false; break; }
        if (taken[cellIndex(ni, nj)]) { ok = false; break; }
        if (!flatDryCell(ni, nj)) { ok = false; break; }
        if (nearProp(cellX(ni), cellZ(nj))) { ok = false; break; }
      }
      if (ok) placed = { tpl: t, ox, oz };
    }
    if (!placed) continue;

    const id = puddles.length;
    // `area` is the number of cells in the sheet. The depth is derived from it
    // rather than chosen independently: a wide puddle is a pool that has been
    // collecting for longer, so the two should agree. The 7-to-21 range is what
    // the templates above can actually produce.
    const area = placed.tpl.cells.length;
    const depthNorm = Math.min(1, (area - 7) / 14);
    const depth = Math.min(
      MAX_DEPTH,
      Math.max(MIN_DEPTH, MIN_DEPTH + (MAX_DEPTH - MIN_DEPTH) * depthNorm + (rnd() - 0.5) * 0.02)
    );

    // Deeper puddles are more saturated and more opaque; shallow ones are nearly
    // clear. The colour comes from the blue end of the sea's own ramp - the
    // shallowest greens are for sunlit sand under an inch of water, and at
    // puddle alpha over a green meadow they blend into the grass and read as a
    // slab of damp stone rather than as water. The turquoise-to-blue pair keeps
    // the sheet unmistakably water on both grass and sand without turning the
    // meadow into a set of swimming pools.
    const shallow = new THREE.Color().setHex(PALETTE.water[2], THREE.SRGBColorSpace);
    const deep = new THREE.Color().setHex(PALETTE.water[1], THREE.SRGBColorSpace);
    const color = shallow.clone().lerp(deep, 0.2 + depthNorm * 0.65);

    const cells: { x: number; z: number; y: number }[] = [];
    for (const c of placed.tpl.cells) {
      const ni = placed.ox + c.dx;
      const nj = placed.oz + c.dz;
      const x = cellX(ni);
      const z = cellZ(nj);
      const y = levelAtWorld(x, z) * VOXEL;
      cells.push({ x, z, y });
      grid[cellIndex(ni, nj)] = id + 1;
      taken[cellIndex(ni, nj)] = 1;
    }

    // Reserve the gap around the whole blob, not just each cell: the rim needs
    // one cell, and the gap on top of that is what keeps two puddles from
    // reading as one.
    for (const c of placed.tpl.cells) {
      markTaken(placed.ox + c.dx, placed.oz + c.dz, MIN_GAP);
    }

    let sx = 0;
    let sz = 0;
    for (const c of cells) { sx += c.x; sz += c.z; }
    puddles.push({
      id,
      cx: sx / cells.length,
      cz: sz / cells.length,
      area,
      depth,
      color,
      alpha: 0.4 + depthNorm * 0.3,
      cells,
    });
  }

  // ------------------------------------------------------------- water mesh
  //
  // One flat quad per water cell, exactly like the sea: the sheet is coplanar
  // with itself, so it needs no depth writes and the same shader can carry the
  // per-cell opacity and the ripple texture. The only difference is the height
  // it sits at and the fact that its alpha is multiplied by the weather's own
  // wetness.
  const puddleCells: { x: number; z: number; y: number; alpha: number; color: THREE.Color }[] = [];
  for (const p of puddles) {
    for (const c of p.cells) {
      puddleCells.push({ x: c.x, z: c.z, y: c.y, alpha: p.alpha, color: p.color });
    }
  }

  const waterGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const topAttr = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, puddleCells.length) * 3), 3);
  topAttr.setUsage(THREE.DynamicDrawUsage);
  waterGeo.setAttribute('aTop', topAttr);
  const alphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, puddleCells.length)), 1);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);
  waterGeo.setAttribute('aAlpha', alphaAttr);

  const waterMat = voxelMaterial({ rough: 0.12, tex: 'water', instAlpha: true });
  const waterMesh = new THREE.InstancedMesh(waterGeo, waterMat, Math.max(1, puddleCells.length));
  waterMesh.instanceColor = new THREE.InstancedBufferAttribute(
    new Float32Array(Math.max(1, puddleCells.length) * 3), 3
  );
  waterMesh.frustumCulled = false;
  waterMesh.receiveShadow = true;
  waterMesh.count = puddleCells.length;

  const m = new THREE.Matrix4();
  for (let k = 0; k < puddleCells.length; k++) {
    const c = puddleCells[k];
    m.makeScale(1, 1, 1);
    m.setPosition(c.x, c.y + 0.015, c.z);
    waterMesh.setMatrixAt(k, m);
    _c.copy(c.color);
    waterMesh.setColorAt(k, _c);
    _c.toArray(topAttr.array, k * 3);
    alphaAttr.setX(k, c.alpha);
  }
  waterMesh.instanceMatrix.needsUpdate = true;
  waterMesh.instanceColor!.needsUpdate = true;
  topAttr.needsUpdate = true;
  alphaAttr.needsUpdate = true;
  waterMesh.renderOrder = 0;
  group.add(waterMesh);

  // ------------------------------------------------------------------- rim
  //
  // The 4-neighbour band around every puddle, drawn as one quad per cell on the
  // ground itself. Duplicate cells are skipped with a set, because two puddles
  // close together would otherwise draw their shared edge twice at twice the
  // darkness.
  const rimKeys = new Set<number>();
  const rimCells: { x: number; z: number; y: number }[] = [];
  for (const p of puddles) {
    for (const c of p.cells) {
      const base = worldCell(c.x, c.z);
      if (!base) continue;
      const level = levelAtWorld(c.x, c.z);
      const neighbours = [
        { i: base.i + 1, j: base.j },
        { i: base.i - 1, j: base.j },
        { i: base.i, j: base.j + 1 },
        { i: base.i, j: base.j - 1 },
      ];
      for (const n of neighbours) {
        if (n.i < 0 || n.j < 0 || n.i >= GRID || n.j >= GRID) continue;
        const key = cellIndex(n.i, n.j);
        if (rimKeys.has(key)) continue;
        if (grid[key] !== 0) continue;
        const nx = cellX(n.i);
        const nz = cellZ(n.j);
        if (levelAtWorld(nx, nz) !== level) continue;
        rimKeys.add(key);
        rimCells.push({ x: nx, z: nz, y: level * VOXEL });
      }
    }
  }

  const rimGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const rimMat = new THREE.MeshBasicMaterial({
    color: PALETTE.puddleRim,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    // The rim is a stain on the ground, not a surface with a front. It is only
    // ever seen from above, but the camera can cross the waterline at the shore.
    side: THREE.FrontSide,
  });
  const rimMesh = new THREE.InstancedMesh(rimGeo, rimMat, Math.max(1, rimCells.length));
  rimMesh.frustumCulled = false;
  rimMesh.count = rimCells.length;
  for (let k = 0; k < rimCells.length; k++) {
    const c = rimCells[k];
    m.makeScale(1, 1, 1);
    m.setPosition(c.x, c.y + 0.006, c.z);
    rimMesh.setMatrixAt(k, m);
    // A little cell-to-cell variation, so the band is a damp edge rather than a
    // vector outline drawn with a ruler. It is a brightness only: the hue comes
    // from the material, and tinting the instances as well would multiply the
    // same teal twice and turn the whole band almost black.
    _c.setScalar(0.88 + rnd() * 0.22);
    rimMesh.setColorAt(k, _c);
  }
  rimMesh.instanceMatrix.needsUpdate = true;
  rimMesh.instanceColor!.needsUpdate = true;
  rimMesh.renderOrder = 0;
  group.add(rimMesh);

  group.visible = false;

  // ----------------------------------------------------------------- weather
  let wet = 0;
  let dirty = true;

  const applyWet = (): void => {
    const k = wet;
    for (let i = 0; i < puddleCells.length; i++) {
      alphaAttr.setX(i, puddleCells[i].alpha * k);
    }
    alphaAttr.needsUpdate = true;
    rimMat.opacity = 0.34 * k;
    group.visible = k > 0.001;
  };

  applyWet();

  return {
    group,

    at(x, z) {
      const cell = worldCell(x, z);
      if (!cell) return null;
      const id = grid[cellIndex(cell.i, cell.j)];
      if (id === 0) return null;
      const p = puddles[id - 1];
      return { depth: p.depth, area: p.area, y: levelAtWorld(x, z) * VOXEL + 0.015 };
    },

    setWet(value) {
      const next = Math.max(0, Math.min(1, value));
      if (Math.abs(next - wet) < 0.0005) return;
      wet = next;
      dirty = true;
    },

    get wet() {
      return wet;
    },

    get count() {
      return puddles.length;
    },

    centers: puddles.map((p) => ({ x: p.cx, z: p.cz, area: p.area, depth: p.depth })),

    update() {
      if (!dirty) return;
      dirty = false;
      applyWet();
    },
  };
}
