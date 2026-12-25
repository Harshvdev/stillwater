import * as THREE from 'three';
import { SEA_Y, VOXEL, LEVEL_GRASS_HI, levelAtWorld, plantTopAt } from './island';
import { CANOPY_TOP, canopyTopAt } from './trees';
import { PALETTE } from './palette';
import { dayState } from './daynight';
import { getPixelScale } from './camera';
import { getWindAt } from './wind';
import { PuddleSystem } from './puddles';
import { SplashSystem } from './splash';

/**
 * Rain.
 *
 * RAIN IS PLACED BY WHERE IT LANDS
 *
 * The brief was specific: the camera should show the rain in front of it, and a
 * streak in the picture should be on its way to something the player can see,
 * not hanging in a cloud that has been cut off at the edge. The way to get there
 * is not to fill a world slab around the camera and clip it - that is what leaves
 * drops falling through ground the frame has cropped away, or hanging over an
 * island the camera cannot see, and it gets worse the further you zoom in,
 * because the frame covers less of the island while the slab stays the same size.
 *
 * So a drop is made the other way round, exactly as the reference does it: pick
 * a point on the screen, walk the view ray through that point down until it
 * meets a surface, and start the drop a short column above that meeting point.
 * A surface is the sea, a puddle, the grass, a flower's head or a tree's leaves
 * - everything the drop would visibly stop on. A drop that fell through a canopy
 * into the ground beneath it, or vanished into the grass under a bloom, was the
 * most obvious version of "it is not landing on anything" at close zoom; the
 * cover heights in island.ts and trees.ts exist so the march and the impact test
 * both know the top of the plant as well as the top of the terrain.
 *
 * THE FIELD IS LARGER THAN THE FRAME
 *
 * The same field also has to be wider than the picture, because walking spreads
 * new ground into it faster than a fresh strip can be rained on. A strip that has
 * just entered the frame starts dry and needs about a drop lifetime to reach the
 * density everywhere else has; at walking speed that puts a band of thin rain -
 * or no rain at all - along the leading edge, which is exactly where the player
 * is looking. So the spawn and cull bounds are the frame plus a margin on every
 * side, sized as the distance the camera covers in about two drop lifetimes.
 * That band is rained on before it is ever shown, and by the time the camera
 * walks it into the picture it already has a full field in it. The margin is off
 * screen, so its drops are clipped by the projection and their impacts are not
 * spent on the splash pool: the picture does not lose a single mark to work that
 * cannot be seen. The extra slots are the price, and they are cheap next to the
 * hole the narrower field used to hold open at the edge.
 *
 * The field's density is a world density: drops per square unit of the island
 * the frame is showing. That is what zooming changes. Zooming out widens the
 * window, brings more island into it, and brings the extra drops with it;
 * zooming in narrows the window and takes them away. The result is that a given
 * patch of ground is rained on equally hard at every zoom, instead of the close
 * view turning into a downpour over a few tiles and the wide view thinning out
 * into a drizzle over the whole island. The margin is counted at the same
 * density, so the picture itself keeps the density the field was tuned at; the
 * extra slots are all outside it.
 *
 * The drops themselves are world positions, not children of the camera, so
 * walking and panning move the field across the island instead of gluing it to
 * the lens. And the 100% rule on the sea is honest for the picture: every drop
 * the player can see reach water rings.
 *
 * BIRTHS ARE FADED IN
 *
 * Even with the margin, a drop is still born at a point in the field rather than
 * walking into it from an edge, so a birth can land inside the picture. Each
 * streak therefore comes up from zero opacity over the first small part of its
 * fall. This is the difference between rain that is continuously falling and
 * rain that is visibly being drawn: standing still the pops hide in the curtain,
 * but walking turns the whole ground into a reference and a full-brightness
 * streak appearing in mid-air, in one frame, reads as the renderer late to catch
 * up with the camera.
 *
 * THE STREAKS ARE SCREEN-SIZED
 *
 * A one-world-unit streak is a smear at the far zoom and a bar at the near one,
 * because the frame covers 12 to 60 world units. Rain is a screen-space effect
 * here: the streak is authored in texels and multiplied by the live world units
 * per texel, so it is exactly as wide at every zoom and reads at the resolution
 * the game actually draws at. A subpixel box would flicker; a fixed world width
 * would vanish when the camera pulled back.
 *
 * NEEDLES, NOT BARS
 *
 * A raindrop is a thin line of water, and it is drawn here as one: a single
 * texel wide, three to eight tall, with a pale head at the bottom and a colder,
 * fading tail above it. That gradient is not decoration. A uniform white bar is
 * what makes stylised rain look like scratched wire - the eye reads a hard edge
 * at both ends and a constant colour down the middle, and nothing about it says
 * water. A drop whose leading edge is the brightest part, where it meets the
 * light, and whose trail dissolves upward reads as a streak that is already
 * moving. The three lengths are the reference's own typology - long thin,
 * ordinary, short heavy - and each drop's own length and brightness are jittered
 * at birth so the field never shows a repeated stamp.
 *
 * WHY NOTHING IS LIT
 *
 * A lit streak is invisible at night, in shadow, and under a canopy - the three
 * places rain most needs to read. The streaks are self-lit and take their
 * brightness from the time of day instead, so they dim with the world without
 * ever disappearing.
 */

// Sized for the field plus its margin at the widest zoom on a wide window.
// The visible frame holds about 850 drops at the default view; the field is
// roughly twice that once the margin is included, and the wide end is a few
// times more again.
const MAX_STREAKS = 6000;

// The rain's density, in drops per square world unit. The frame is a window onto
// the island, so this is the real thing: how many drops are falling over a unit
// of ground the camera can see. The count is this times the field's world area,
// which makes zoom the only thing that changes it - a wider window holds more
// island, so it holds more rain, and the ground gets the same rain either way.
//
// Calibrated so the default view (frustum 44 on this window) holds about 850
// drops in the picture, the density the field was tuned at; the field itself
// carries about 2100, the rest in the margin. The count is the product, so the
// close view gets proportionally fewer and the wide view more.
const DROPS_PER_SQUARE_UNIT = 0.16;

// How far past the frame the field extends, as a fraction of the frame's
// height, on every side. This is the strip the camera walks into: a fresh strip
// needs a drop lifetime to fill, and the camera covers this much ground in about
// two of them, so a strip is already raining when it reaches the picture. A
// fraction of the frame height rather than a fixed world distance because a
// drop's lifetime is itself a fraction of the frame's height (see COLUMN_MIN and
// COLUMN_MAX) - the margin then buys the same amount of fill time at every zoom.
const STREAM_MARGIN = 0.5;

// How far above its landing point a drop is born, as a fraction of the frame's
// height. This is its lifetime, expressed in the only units that matter to the
// eye: a drop that starts a quarter of a frame up has about a second of fall,
// at the speeds below, and reads as weather rather than as a fixed sprite
// hanging over the ground. The low end is the short, quick drop and the high
// end the long one, so the field does not pulse in unison.
const COLUMN_MIN = 0.26;
const COLUMN_MAX = 0.46;

// The ray march's step, in world units along the view. The march only covers
// the band of height the island can occupy (MAX_SURFACE_Y down to the sea), so
// this is a few dozen lookups per drop; 0.4 is fine enough that the landing
// point is within a third of a voxel of where the ray really crosses.
const HIT_STEP = 0.4;

// How many texels of slack a drop gets past the side or bottom of the frame
// before it is recycled. A drop is never *spawned* out there - it has to walk
// out, on the wind - and a streak that vanished exactly on the edge would pop.
// There is no top margin: drops that are born above the top edge on purpose must
// survive the trip down into view.
const EDGE_TEXELS = 8;

// How long a new drop takes to become fully visible. Most drops are born inside
// the frame - the spawn walks a screen point down to a surface and starts the
// drop just above it - so a birth is, by construction, a drop appearing in
// mid-air. Standing still that is lost in the curtain; walking is what exposes
// it, because the eye is tracking the ground and a streak that is simply *there*
// on one frame and absent the frame before reads as the renderer catching up.
// Fading the streak in takes the pop out of the birth. The fade is measured both
// in time and in screen distance (a fraction of the frame's own height), so it
// is never a single frame at the close zoom and never a slow materialisation at
// the wide one.
const FADE_IN_SECONDS = 0.06;
const FADE_IN_FRACTION = 0.05;

// Fall speed. Rain is at terminal velocity - it does not accelerate visibly over
// the height of this frame - so this is a constant with a little variation.
const MIN_FALL = 11;
const MAX_FALL = 16;

// How far the wind pushes a drop sideways, as a fraction of the wind sample. A
// little tilt is what makes rain read as moving air rather than as falling wire.
const WIND_DRIFT = 0.8;

// Streak lengths in screen texels. The lengths are the reference's own typology
// - a long thin drop, an ordinary one, and a short heavy one - rescaled to this
// frame's height. The head of each is bright and its tail fades to a colder
// blue, which is what separates a water line from a scratch of white paint.
const STREAK_LEN = [8, 5, 3] as const;
const STREAK_WEIGHT = [0.9, 1.0, 1.15] as const;

// Width in texels. The heavy drop is the one exception to the one-pixel rule: a
// fat drop is a wider line of water, not just a brighter one, and at 1.35 texels
// it renders as a two-pixel-wide needle on the frames where it rounds outward.
const STREAK_WIDTH = [1, 1, 1.35] as const;

// The far end of the march. A ray from the top of the frame reaches the sea in
// well under this at the widest zoom, so it is a bound on a runaway loop rather
// than a visible distance.
const DEPTH_NEAR = 3;
const DEPTH_FAR = 140;

// Chance that a drop hitting bare ground leaves a visible mark. The other four
// in five land silently: a pop on every drop across a meadow is not a light
// shower, it is static.
const GROUND_CHANCE = 0.2;

// The tallest surface a drop can land on: the crown of a tree standing on the
// highest plateau. The rain marches down from here rather than from the top of
// the frame, because the sky between the frame's top edge and this height is
// the largest part of most rays and none of it can hit anything. That is what
// keeps the spawn lookup to a few dozen steps instead of a hundred.
//
// It is built from the tree's own constant rather than restated, so a taller
// tree cannot leave a band of canopy that drops are born inside of.
const MAX_SURFACE_Y = LEVEL_GRASS_HI * VOXEL + CANOPY_TOP + 0.01;

// How fast the weather itself changes: the time constant, in seconds, of the
// puddle wetness. Rain arrives in about two seconds and dries out over four, so
// switching it off does not leave puddles behind as if nothing happened.
const WET_IN_TAU = 0.7;
const WET_OUT_TAU = 1.4;

export const RAIN_DEFAULTS = { enabled: true, intensity: 1 };

export const rainState = {
  enabled: RAIN_DEFAULTS.enabled,
  /** The requested intensity, 0..1. */
  intensity: RAIN_DEFAULTS.intensity,
  /** The eased intensity the scene is actually using, 0..1. */
  level: 0,
  /** How wet the ground is, 0..1. Drives the puddles. */
  wet: 0,
  /** Live streaks, for the debug panel. */
  streaks: 0,
  /** Impacts in the last second, for the debug panel. */
  impacts: 0,
  /** Total impacts since load, split by surface. */
  seaHits: 0,
  puddleHits: 0,
  groundHits: 0,
  /** Tree crowns, flower heads and grass blades. */
  coverHits: 0,
};

export function setRainEnabled(on: boolean): void {
  rainState.enabled = on;
}

export function setRainIntensity(v: number): void {
  rainState.intensity = Math.max(0, Math.min(1, v));
}

interface Streak {
  x: number; y: number; z: number;
  fall: number;
  driftX: number;
  driftZ: number;
  variant: number;
  // Length in screen texels, chosen once at birth. Varying it per drop is what
  // keeps the field from looking like three sizes of stamp: two long drops side
  // by side at exactly 8 texels are a pattern, and 7.4 next to 8.6 is weather.
  length: number;
  tint: number;
  age: number;
  live: boolean;
}

interface Surface {
  y: number;
  kind: 'sea' | 'puddle' | 'ground' | 'cover';
  depth: number;
  area: number;
}

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _dir = new THREE.Vector3();
const _upAxis = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _right = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _fwd = new THREE.Vector3();
// The point on the near plane where a spawn ray enters, before it is marched.
const _ray = new THREE.Vector3();

// The three stops of a rain streak, converted once. Instance colours are linear
// and the palette is authored in sRGB, so they have to go through the same
// conversion as every other colour in the scene.
const RAIN_HEAD = new THREE.Color().setHex(PALETTE.rain, THREE.SRGBColorSpace);
const RAIN_TAIL = new THREE.Color().setHex(PALETTE.rainTail, THREE.SRGBColorSpace);
const RAIN_DEEP = new THREE.Color().setHex(PALETTE.rainDeep, THREE.SRGBColorSpace);
// Instance colours are a brightness only. The hue lives in the shader, because
// it changes along the streak; tinting the instances as well would multiply the
// same blue into both ends and flatten the gradient back into one colour.
const _white = new THREE.Color(1, 1, 1);

export interface RainSystem {
  group: THREE.Group;
  update(dt: number, camera: THREE.OrthographicCamera, player: THREE.Group, t: number): void;
}

export function createRain(puddles: PuddleSystem, splash: SplashSystem): RainSystem {
  const group = new THREE.Group();

  // The streaks.
  //
  // A plane, not a box. A box - even one a single texel across - is a solid, and
  // the camera sees three of its faces at once: the two sides add their widths
  // together and the bottom cap shows as a little square. The result is the pin
  // shape this used to have, a wide head on a thin stem. A camera-facing quad
  // has exactly one width on screen, so a one-texel scale really is one pixel.
  // The camera never rolls in this game, and the streaks are re-aimed every
  // frame anyway, so billboarding them costs one basis per frame for the whole
  // field.
  //
  // The material is unlit with a small shader patch that runs a gradient down
  // the quad's own long axis: the bottom (leading) edge gets the pale head
  // colour and full opacity, and the length above it steps through a colder
  // mid blue into a deep one while fading out. That gradient is the entire
  // difference between a rain needle and a white stick.
  const geo = new THREE.PlaneGeometry(1, 1);
  // Per-drop visibility. A new drop starts at zero and comes up over the first
  // fraction of its fall; see FADE_IN_FRACTION. It cannot live in instanceColor,
  // because that multiplies the colour, not the alpha: a half-faded streak would
  // be a darker streak, not a fainter one.
  const fadeAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STREAKS), 1);
  geo.setAttribute('aFade', fadeAttr);

  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    // Transparent so the tail can fade, and so the streaks sort into the
    // transparent queue after the opaque world: a streak in front of the sea
    // draws in front of it. It does not write depth, which also keeps the GTAO
    // pass from seeing the streaks and fringing every one of them with a dark
    // halo.
    transparent: true,
    depthWrite: false,
    depthTest: true,
    // The quad is aimed with its front face at the camera, but a drop seen from
    // the far side of a tilt is still the same drop. Double-sided is one flag
    // and removes a class of "some drops vanished" bug entirely.
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'rain:streak';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHead = { value: RAIN_HEAD };
    shader.uniforms.uTail = { value: RAIN_TAIL };
    shader.uniforms.uDeep = { value: RAIN_DEEP };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
// 0 at the head of the drop, 1 at the tail. Taken from the quad's own length so
// it is independent of where the instance is and which way it is falling.
varying float vTail;
// How visible this drop is. Zero at birth, one once it has fallen far enough
// that a pop cannot be seen.
attribute float aFade;
varying float vFade;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vTail = clamp(position.y + 0.5, 0.0, 1.0);
vFade = aFade;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vTail;
varying float vFade;
uniform vec3 uHead;
uniform vec3 uTail;
uniform vec3 uDeep;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
// The head is the water catching the light; the tail is the same water seen
// through more of itself and the scene behind it. Three stops, not two: a
// straight head-to-tail mix leaves the middle of the needle at the halfway
// colour, so the whole stroke stays one pale blue that only changes opacity,
// and that is exactly what reads as a white scratch. The first step runs fast
// over the bottom third, the bright part of the drop, and the second carries
// the rest of the length down into the deeper blue.
vec3 streakColor = mix(uHead, uTail, smoothstep(0.0, 0.42, vTail));
streakColor = mix(streakColor, uDeep, smoothstep(0.42, 1.0, vTail));
diffuseColor.rgb *= streakColor;
diffuseColor.a *= mix(1.0, 0.12, smoothstep(0.3, 1.0, vTail));
diffuseColor.a *= vFade;`
      );
  };
  const mesh = new THREE.InstancedMesh(geo, mat, MAX_STREAKS);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STREAKS * 3), 3);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  // After the water (0) and the splash (1), so rain always reads as being in
  // front of the surface it is about to land on.
  mesh.renderOrder = 2;
  group.add(mesh);

  const streaks: Streak[] = [];
  for (let i = 0; i < MAX_STREAKS; i++) {
    streaks.push({
      x: 0, y: 0, z: 0, fall: 0, driftX: 0, driftZ: 0,
      variant: 0, length: 0, tint: 1, age: 0, live: false,
    });
  }
  // Dead slots, so the top-up at the end of a frame is a pop rather than a scan
  // of the whole pool per new drop. At the widest zoom several hundred drops are
  // born at once, and that scan would be quadratic exactly when it hurts.
  const free: number[] = [];
  for (let i = 0; i < MAX_STREAKS; i++) free.push(i);
  let liveCount = 0;

  // Deterministic jitter. Same reasoning as the splash pool: a burst of spawns
  // should not come out as a repeated pattern, and the sequence should be stable
  // enough to compare two frames by eye.
  let seed = 0x9a1f;
  const rnd = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  /** What a raindrop at this world point would land on. */
  const surfaceAt = (x: number, z: number): Surface => {
    // Leaves, petals and blades first. They are the highest thing at a point,
    // and a drop that fell past a canopy or a flower into the ground beneath it
    // is exactly the bug this answers: the plant stayed dry and the drop
    // vanished through it. A cell's recorded top is the surface the drop
    // reaches, so both the ray march and the impact test agree.
    //
    // Trees before flowers and grass: a canopy is well above both, and where a
    // tuft grows under a tree it is the leaves the rain lands on.
    const cover = Math.max(canopyTopAt(x, z), plantTopAt(x, z));
    if (cover > 0) return { y: cover, kind: 'cover', depth: 0, area: 0 };

    const puddle = puddles.at(x, z);
    if (puddle) {
      return { y: puddle.y, kind: 'puddle', depth: puddle.depth, area: puddle.area };
    }
    const level = levelAtWorld(x, z);
    // Zero is the wet shelf at the waterline, and everything below it is the
    // seabed. Both splash as water: the shelf is flush with the sea and there is
    // no meaningful difference to a raindrop.
    if (level <= 0) return { y: SEA_Y, kind: 'sea', depth: 0, area: 0 };
    return { y: level * VOXEL, kind: 'ground', depth: 0, area: 0 };
  };

  /**
   * Put one drop over a piece of ground in the field.
   *
   * The screen point comes first. A point is picked in the field, the view ray
   * through it is marched down until it meets a surface - the sea, a puddle, the
   * grass, a leaf or a blade - and the drop is placed a short column above that
   * meeting point. Two things follow from doing it in that order:
   *
   * 1. Every drop has a landing place, and it is the field's landing place
   *    rather than a guess on a world grid. The field is wider than the picture,
   *    so a landing may be outside the frame; that is the point of the margin
   *    (see the note at the top of the file), and such a drop is clipped and its
   *    impact is ignored until the camera brings it in.
   * 2. The field covers its window evenly. The spawn point is chosen on the
   *    screen, not on the world grid, so the drops do not cluster wherever the
   *    island happens to be densest in view. How many of them there are is the
   *    density constant's business, not this function's.
   *
   * The march starts at MAX_SURFACE_Y rather than at the top of the field. The
   * camera rides thirty units up and the tallest tree top is under ten, so most
   * of the ray is empty sky; skipping it keeps the spawn to a few dozen surface
   * lookups rather than a hundred.
   */
  const spawn = (
    st: Streak, camera: THREE.OrthographicCamera,
    right: THREE.Vector3, up: THREE.Vector3, fwd: THREE.Vector3,
    halfW: number, halfH: number
  ): void => {
    // A point in the field, in world units from its centre. Keeping the landing
    // inside these bounds is all the framing a spawn needs: an orthographic
    // camera's rays are parallel, so a point on the ray projects to the same
    // screen point all the way down it.
    const s = (rnd() * 2 - 1) * halfW;
    const v = (rnd() * 2 - 1) * halfH;
    _ray.copy(camera.position).addScaledVector(right, s).addScaledVector(up, v);

    // Walk down from the tallest thing the rain can land on. `fwd.y` is
    // negative - the camera looks down at the island - so this is the distance
    // along the ray at which it enters the band that contains all surfaces.
    let d = (MAX_SURFACE_Y - _ray.y) / fwd.y;
    if (d < DEPTH_NEAR) d = DEPTH_NEAR;

    // The band is four world units of height, which is about twenty steps; the
    // bound is only here so a geometry change cannot turn into a hang.
    for (let i = 0; i < 64 && d < DEPTH_FAR; i++) {
      const x = _ray.x + fwd.x * d;
      const y = _ray.y + fwd.y * d;
      const z = _ray.z + fwd.z * d;
      const surf = surfaceAt(x, z);
      if (y <= surf.y) {
        // The landing is in the field by construction. The only authored choice
        // left is how high to start above it, which is the drop's lifetime - and
        // that is a fraction of the picture's height, not the field's, so the
        // margin does not stretch every drop in the field with it.
        const frameHeight = camera.top - camera.bottom;
        const column = (COLUMN_MIN + rnd() * (COLUMN_MAX - COLUMN_MIN)) * frameHeight;

        st.x = x;
        st.y = surf.y + column;
        st.z = z;
        st.fall = MIN_FALL + rnd() * (MAX_FALL - MIN_FALL);
        st.driftX = (rnd() - 0.5) * 0.35;
        st.driftZ = (rnd() - 0.5) * 0.35;
        st.variant = Math.floor(rnd() * 3);
        st.length = STREAK_LEN[st.variant] * (0.82 + rnd() * 0.36);
        st.tint = 0.84 + rnd() * 0.26;
        st.age = 0;
        st.live = true;
        return;
      }
      d += HIT_STEP;
    }

    // No surface anywhere along the ray: only possible if DEPTH_FAR were ever
    // shortened below the distance to the sea. Put the drop over the sea at the
    // point the ray would have reached, so the pool never loses a slot.
    st.x = _ray.x + fwd.x * d;
    st.y = SEA_Y + COLUMN_MIN * (camera.top - camera.bottom);
    st.z = _ray.z + fwd.z * d;
    st.fall = MIN_FALL + rnd() * (MAX_FALL - MIN_FALL);
    st.driftX = (rnd() - 0.5) * 0.35;
    st.driftZ = (rnd() - 0.5) * 0.35;
    st.variant = Math.floor(rnd() * 3);
    st.length = STREAK_LEN[st.variant] * (0.82 + rnd() * 0.36);
    st.tint = 0.84 + rnd() * 0.26;
    st.age = 0;
    st.live = true;
  };

  /**
   * One drop has landed in the picture. Decide what it hit and how hard.
   *
   * The caller has already discarded landings in the field's margin, so every
   * mark made here is one the player can see - which is what keeps the splash
   * pool spent on the picture rather than on the strip of field outside it.
   */
  const impact = (st: Streak, brightness: number, px: number): void => {
    const surf = surfaceAt(st.x, st.z);
    const weight = STREAK_WEIGHT[st.variant];

    if (surf.kind === 'cover') {
      // Leaves, petals and blades. A tree crown or a tuft is a small target, so
      // there is none of the bare ground's four-in-five silence here: if a drop
      // reached the cover at all, it should be seen stopping on it. The mark
      // itself is the ground's speck - a drop on a leaf has no water to ring -
      // so it reads as the same hit, one surface up.
      rainState.coverHits++;
      splash.rainImpact(st.x, surf.y, st.z, 'ground', 0.12 * weight, px, brightness);
      return;
    }

    if (surf.kind === 'ground') {
      // Four in five bare-ground hits are silent. The counter still counts the
      // hit, because it is a hit - what is skipped is the mark, not the physics.
      rainState.groundHits++;
      if (rnd() > GROUND_CHANCE) return;
      splash.rainImpact(st.x, surf.y, st.z, 'ground', 0.12 * weight, px, brightness);
      return;
    }

    if (surf.kind === 'puddle') {
      // The two numbers the brief asked for, and nothing else: how deep the
      // puddle is, and how much surface the crest has to cross. Both are
      // normalised against the ranges the templates can actually produce.
      const depthN = Math.max(0, Math.min(1, (surf.depth - 0.05) / 0.11));
      const areaN = Math.max(0, Math.min(1, (surf.area - 7) / 14));
      const energy = Math.max(0, Math.min(1, 0.18 + 0.42 * depthN + 0.4 * areaN)) * weight;
      rainState.puddleHits++;
      splash.rainImpact(st.x, surf.y, st.z, 'puddle', energy, px, brightness);
      return;
    }

    // The sea, and every single drop that reaches it. No dice roll here on
    // purpose: the brief was 100%, and a sparse sprinkle of rings over a
    // downpour is exactly what it was ruling out.
    rainState.seaHits++;
    splash.rainImpact(st.x, surf.y, st.z, 'sea', 0.35 * weight, px, brightness);
  };

  let impactAccum = 0;
  let impactClock = 0;

  return {
    group,

    update(dt, camera, player, t) {
      // The camera has just been moved and aimed this frame; its world matrix is
      // otherwise only refreshed at render time, one frame behind where the rain
      // is being placed.
      camera.updateMatrixWorld();

      // The camera's basis, and the frame extents. Right and up are its local
      // axes; forward is its -Z.
      const e = camera.matrixWorld.elements;
      _right.set(e[0], e[1], e[2]);
      _camUp.set(e[4], e[5], e[6]);
      _fwd.set(-e[8], -e[9], -e[10]);

      const halfW = (camera.right - camera.left) / 2;
      const halfH = (camera.top - camera.bottom) / 2;
      const px = getPixelScale();

      // The field is the frame plus the stream margin. Drops are spawned and
      // aged over this larger window; the picture is just the middle of it.
      const streamMargin = STREAM_MARGIN * (halfH * 2);
      const fieldHalfW = halfW + streamMargin;
      const fieldHalfH = halfH + streamMargin;

      // Ease the weather. Six per second on the way up, two and a half on the
      // way down: rain arrives quickly and stops gradually, which is also what
      // gives the last drops time to land instead of vanishing mid-air.
      const targetLevel = rainState.enabled ? rainState.intensity : 0;
      const ease = targetLevel > rainState.level ? 6 : 2.5;
      rainState.level += (targetLevel - rainState.level) * Math.min(1, dt * ease);
      if (Math.abs(targetLevel - rainState.level) < 0.001) rainState.level = targetLevel;

      // The ground soaks and dries on its own clock. It starts as soon as there
      // is any rain at all and only begins to dry once the last of it has gone.
      // Exponential toward the target with a time constant rather than a fixed
      // rate: the last tenth of the fade should not take as long as the first
      // nine, or switching the rain off appears to hang.
      const wetTarget = rainState.level > 0.05 ? 1 : 0;
      const wetTau = wetTarget > rainState.wet ? WET_IN_TAU : WET_OUT_TAU;
      rainState.wet += (wetTarget - rainState.wet) * (1 - Math.exp(-dt / wetTau));
      if (rainState.wet < 0.001) rainState.wet = 0;
      if (rainState.wet > 0.999) rainState.wet = 1;
      puddles.setWet(rainState.wet);
      puddles.update();

      // How many drops are in the field.
      //
      // Drops per square world unit, times the field's world area. The frame is
      // a window onto the island: zooming out makes that window wider and taller
      // in world units, so the same rain has to be represented by more drops or
      // the ground would get less of it. The old count was tied to the screen
      // instead, which held the number still while the window's world area
      // changed - so the wide view was the same 850 drops spread over the whole
      // island, and a square of grass got a fraction of the rain it got up
      // close. The margin is counted too, at the same density, so the picture
      // keeps that density while the field has something to walk into. The cap
      // is the pool.
      const area = (fieldHalfW * 2) * (fieldHalfH * 2);
      const target = Math.min(
        MAX_STREAKS,
        Math.max(0, Math.round(area * DROPS_PER_SQUARE_UNIT * rainState.level))
      );

      // How bright a streak is allowed to be. The key light, not the sky fill:
      // the hemisphere term barely moves across the cycle (the moon keeps it up
      // for the whole night), so a field lit from it looks the same at midnight
      // as at noon. What actually changes between them is the sun, and the
      // moon counts for a third of it - it is a dimmer, broader source, and the
      // rain should read as moonlight on water after dark rather than as daylit
      // water in a dark room. The floor keeps the drops from disappearing
      // altogether; it is not zero, because rain you cannot see is not rain.
      const key = dayState.sunIntensity + dayState.moonIntensity * 0.33;
      const brightness = 0.3 + 0.7 * Math.max(0, Math.min(1, key / 3.6));

      // The wind is sampled once for the whole field. Rain is a wide, thin thing;
      // per-drop wind would just make the curtain shimmer in place.
      const wind = getWindAt(player.position.x, player.position.z, player.position.y, t);
      const windX = wind.vx * WIND_DRIFT;
      const windZ = wind.vz * WIND_DRIFT;

      // The fall direction, for the streak tilt. The streak's local +Y points
      // *up* the plane, opposite the drop's velocity, so the head of the quad
      // sits at the bottom where the drop is going. The short axis is the
      // camera's own right vector, which is what keeps the needle exactly one
      // texel wide however the wind tilts it; the normal falls out of the other
      // two, so the quad always faces the camera.
      const fallSpeed = (MIN_FALL + MAX_FALL) * 0.5;
      _dir.set(windX, -fallSpeed, windZ).normalize();
      _upAxis.copy(_dir).negate();
      _right.set(e[0], e[1], e[2]).normalize();
      _normal.crossVectors(_right, _upAxis).normalize();
      _basis.makeBasis(_right, _upAxis, _normal);
      _q.setFromRotationMatrix(_basis);

      // How far past the edge a live drop may drift before it is recycled, in
      // world units: a few texels, so a streak has time to clear the edge
      // rather than popping on it. The top has no margin because drops are born
      // above it and have to be allowed to fall in.
      const margin = EDGE_TEXELS * px;

      // The fall distance over which a newborn streak comes up to full opacity:
      // a fixed slice of the frame, so it is the same handful of pixels at every
      // zoom. The time floor is what stops the closest zoom, where a drop crosses
      // the whole frame in a couple of seconds, from turning that slice into
      // little more than one frame of half-visible rain.
      const fadeDistance = FADE_IN_FRACTION * halfH * 2;
      const fadeOf = (st: Streak): number => {
        // The slower of the two clocks: the fade is finished only once the drop
        // has been alive long enough AND has fallen far enough on screen.
        let t = Math.min(
          st.age / FADE_IN_SECONDS,
          (st.age * st.fall) / fadeDistance
        );
        if (t > 1) t = 1;
        return t * t * (3 - 2 * t);
      };

      // ------------------------------------------------------------- update
      let live = 0;
      let n = 0;
      for (let i = 0; i < streaks.length; i++) {
        const st = streaks[i];
        if (!st.live) continue;
        st.age += dt;
        st.x += (windX + st.driftX) * dt;
        st.z += (windZ + st.driftZ) * dt;
        st.y -= st.fall * dt;

        // Camera-relative coordinates. This is the culling test. Drops live over
        // the field, not just the picture, so they are recycled at the field's
        // edge; the frame's own edge is somewhere inside that. Only the sides and
        // the bottom are tested, because the top is where drops are born and
        // where the camera walking forward pulls them in from.
        const dx = st.x - camera.position.x;
        const dy = st.y - camera.position.y;
        const dz = st.z - camera.position.z;
        const s = dx * _right.x + dy * _right.y + dz * _right.z;
        const u = dx * _camUp.x + dy * _camUp.y + dz * _camUp.z;
        const d = dx * _fwd.x + dy * _fwd.y + dz * _fwd.z;

        let dead = false;
        if (st.age > 9 || d < 1.5 || Math.abs(s) > fieldHalfW + margin || u < -fieldHalfH - margin) {
          dead = true;
        }

        // Only look for a surface once the drop is low enough to have reached
        // one. Above MAX_SURFACE_Y the tallest tree top is still below the
        // drop, and the lookup is the only per-drop work that is not arithmetic.
        if (!dead && st.y < MAX_SURFACE_Y) {
          const surf = surfaceAt(st.x, st.z);
          if (st.y <= surf.y) {
            // A drop in the margin is weather the player cannot see. Skip its
            // splash entirely - both the mark and the counter - so the splash
            // pool keeps its slots for the picture. The landing is a little
            // below the drop, hence the correction on u: a drop that is still
            // in view can land on ground that has already left the bottom.
            const landingU = u + (surf.y - st.y) * _camUp.y;
            const onScreen =
              Math.abs(s) <= halfW + margin &&
              landingU >= -halfH - margin &&
              landingU <= halfH + margin;
            if (onScreen) {
              impact(st, brightness, px);
              impactAccum++;
            }
            dead = true;
          }
        }

        if (dead) {
          st.live = false;
          free.push(i);
          continue;
        }

        // Scale: the drop's own width and length in texels. The quad is facing
        // the camera, so no projection factor is needed - a texel on the quad
        // really is a texel on the screen. The geometry is centred, so it is
        // pushed up by half its length: the bright head then sits exactly where
        // the drop is and the tail trails above it, which is what a falling
        // streak actually is.
        const len = st.length * px;
        _p.set(st.x, st.y, st.z).addScaledVector(_upAxis, len * 0.5);
        _s.set(px * STREAK_WIDTH[st.variant], len, 1);
        _m.compose(_p, _q, _s);
        mesh.setMatrixAt(n, _m);

        _c.copy(_white).multiplyScalar(brightness * st.tint);
        _c.toArray(mesh.instanceColor!.array, n * 3);
        fadeAttr.array[n] = fadeOf(st);

        n++;
        live++;
      }

      // Top the field back up. A new drop appears partway up its own fall
      // rather than sliding in from an edge. It fades up over its first fraction
      // of a frame of fall, which is what keeps that birth from reading as the
      // field being drawn inside the picture - most visible when the camera is
      // walking and the eye is locked onto the ground.
      while (live < target && free.length > 0) {
        const st = streaks[free.pop()!];
        spawn(st, camera, _right, _camUp, _fwd, fieldHalfW, fieldHalfH);
        const len = st.length * px;
        _p.set(st.x, st.y, st.z).addScaledVector(_upAxis, len * 0.5);
        _s.set(px * STREAK_WIDTH[st.variant], len, 1);
        _m.compose(_p, _q, _s);
        mesh.setMatrixAt(n, _m);
        _c.copy(_white).multiplyScalar(brightness * st.tint);
        _c.toArray(mesh.instanceColor!.array, n * 3);
        fadeAttr.array[n] = 0;
        n++;
        live++;
      }

      liveCount = live;
      rainState.streaks = liveCount;

      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
      fadeAttr.needsUpdate = true;

      // Impacts per second, for the debug panel.
      impactClock += dt;
      if (impactClock >= 1) {
        rainState.impacts = impactAccum;
        impactAccum = 0;
        impactClock -= 1;
      }
    },
  };
}
