// Pixel Glide: the game sends the list of steps on which the player flapped,
// and the whole flight is replayed here. The course is built from a random
// sequence seeded by the game's ticket, so the server flies exactly the course
// the player flew and works out the score itself.
//
// KEEP IN STEP with js/sim.js in the pixel-glide repo. Everything between the
// two "copied from js/sim.js" lines below is a copy of that file. If the game's
// rules change there, paste them here too, or real scores will be turned away.

const MAX_TICKS = 30 * 60 * 60;   // 30 minutes of flight at 60 steps a second
const MAX_FLAPS = 20000;

// ---------- copied from js/sim.js ----------
const W = 180;                 // logical play area, in art pixels
const H = 320;
const GROUND = 292;            // top of the ground strip
const TICK_HZ = 60;            // simulation steps per second

const GLIDER_X = 48;           // the glider stays at this x; the world scrolls
const HIT_HALF_W = 6;          // hitbox: 12 x 8, a little smaller than the art
const HIT_HALF_H = 4;

const GRAVITY = 0.24;          // px per step, per step
const FLAP_SPEED = -4.2;       // upward speed after a flap
const MAX_FALL = 6;

const GATE_W = 24;
const GATE_SPACING = 96;       // distance from one gate to the next
const FIRST_GATE_X = W + 70;   // a little breathing room before the first gate
const EDGE = 30;               // gap centres stay this far from the top and the ground
const MAX_STEP = 90;           // a gap is never more than this far above or below the last one
const STAR_R = 5;              // star pickup radius
const STAR_CHANCE = 0.35;      // chance of a star between a gate and the next
const STAR_POINTS = 5;         // a gate is worth 1

// Difficulty climbs with the score and tops out at score 60
const RAMP_AT = 60;
const SPEED = [1.25, 1.9];     // scroll speed, px per step
const GAP = [86, 62];          // gap height
const MOVE_FROM = 12;          // gates start drifting up and down from this score
const MOVE_AMP = [4, 22];      // drift amplitude range

const ramp = (score) => Math.min(score, RAMP_AT) / RAMP_AT;
const lerp = (a, b, t) => a + (b - a) * t;

// FNV-1a: turns a ticket (text) into a 32-bit seed
function hashSeed(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h | 0;
}

// mulberry32: small, fast, and the same everywhere
function nextRandom(rng) {
  rng.s = (rng.s + 0x6d2b79f5) | 0;
  let t = rng.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Triangle wave between -1 and 1 (no Math.sin, so every engine agrees)
function tri(u) {
  const f = u - Math.floor(u);
  return 4 * Math.abs(f - 0.5) - 1;
}

function create(seed) {
  return {
    rng: { s: seed | 0 },
    tick: 0,
    y: 150, vy: 0,
    score: 0, gates: 0, stars: 0,
    dead: false,
    gateList: [],              // gates on screen or about to be
    starList: [],              // stars waiting to be picked up
    nextX: FIRST_GATE_X,       // where the next gate will spawn
    lastCentre: null,          // gap centre of the last gate laid out
  };
}

// Lay out the next gate (and maybe a star after it). Called in course order,
// so the random numbers are always drawn in the same order for a seed.
function spawnGate(s) {
  const t = ramp(s.gates + s.gateList.length);   // difficulty of this gate when it's reached (roughly)
  const gap = lerp(GAP[0], GAP[1], t);
  let amp = 0, period = 1, phase = 0;
  const index = s.gates + s.gateList.length;     // how many gates came before this one
  if (index >= MOVE_FROM) {
    amp = lerp(MOVE_AMP[0], MOVE_AMP[1], Math.min(1, (index - MOVE_FROM) / 40)) * nextRandom(s.rng);
    period = 110 + Math.floor(nextRandom(s.rng) * 100);
    phase = nextRandom(s.rng);
  }
  let lo = EDGE + gap / 2 + amp, hi = GROUND - EDGE - gap / 2 - amp;
  if (s.lastCentre !== null) { lo = Math.max(lo, s.lastCentre - MAX_STEP); hi = Math.min(hi, s.lastCentre + MAX_STEP); }
  const centre = lo + (hi - lo) * nextRandom(s.rng);
  const gate = { x: s.nextX, centre, gap, amp, period, phase, passed: false, cy: centre };
  s.gateList.push(gate);
  s.lastCentre = centre;

  if (nextRandom(s.rng) < STAR_CHANCE) {
    // Halfway to the next gate, somewhere a bold flyer can reach
    const sy = Math.max(EDGE, Math.min(GROUND - EDGE, centre + (nextRandom(s.rng) * 2 - 1) * 50));
    s.starList.push({ x: s.nextX + GATE_W / 2 + GATE_SPACING / 2, y: sy, taken: false });
  }
  s.nextX += GATE_SPACING;
}

// Where a gate's gap is centred at this step
function gateCentre(g, tick) {
  return g.amp === 0 ? g.centre : g.centre + g.amp * tri(tick / g.period + g.phase);
}

// One step. `flap` is true if the player tapped since the last step.
// Returns a list of what happened: 'gate', 'star', 'dead'.
function step(s, flap) {
  const events = [];
  if (s.dead) return events;

  if (flap) s.vy = FLAP_SPEED;
  s.vy = Math.min(s.vy + GRAVITY, MAX_FALL);
  s.y += s.vy;
  if (s.y - HIT_HALF_H < 0) { s.y = HIT_HALF_H; s.vy = 0; }   // the sky is a soft ceiling

  const speed = lerp(SPEED[0], SPEED[1], ramp(s.score));
  s.nextX -= speed;
  while (s.nextX < W + GATE_SPACING) spawnGate(s);

  const top = s.y - HIT_HALF_H, bottom = s.y + HIT_HALF_H;
  const left = GLIDER_X - HIT_HALF_W, right = GLIDER_X + HIT_HALF_W;

  for (const g of s.gateList) {
    g.x -= speed;
    g.cy = gateCentre(g, s.tick);
    if (!g.passed && g.x + GATE_W / 2 < GLIDER_X) {
      g.passed = true;
      s.gates++;
      s.score++;
      events.push('gate');
    }
    if (right > g.x && left < g.x + GATE_W) {
      if (top < g.cy - g.gap / 2 || bottom > g.cy + g.gap / 2) s.dead = true;
    }
  }
  while (s.gateList.length && s.gateList[0].x + GATE_W < -8) s.gateList.shift();

  for (const st of s.starList) {
    st.x -= speed;
    if (!st.taken) {
      const dx = st.x - GLIDER_X, dy = st.y - s.y;
      const reach = STAR_R + HIT_HALF_W;
      if (dx * dx + dy * dy < reach * reach) {
        st.taken = true;
        s.stars++;
        s.score += STAR_POINTS;
        events.push('star');
      }
    }
  }
  while (s.starList.length && s.starList[0].x < -8) s.starList.shift();

  if (bottom >= GROUND) { s.y = GROUND - HIT_HALF_H; s.dead = true; }
  if (s.dead) events.push('dead');
  s.tick++;
  return events;
}
// ---------- end of copy ----------

export default {
  maxEntries: 100,

  /**
   * Replay a flight and return its score, or throw if it doesn't add up.
   * data.token: the flight's ticket (it seeds the course)
   * data.flaps: the steps (60 a second, from 0) on which the player flapped, in order
   * data.end:   the step count when the glider crashed
   */
  score(data) {
    const { flaps, end } = data;
    if (typeof data.token !== 'string' || !data.token) throw new Error('no ticket');
    if (!Number.isInteger(end) || end < 1 || end > MAX_TICKS) throw new Error('bad record');
    if (!Array.isArray(flaps) || flaps.length === 0 || flaps.length > MAX_FLAPS) throw new Error('bad record');
    let prev = -1;
    for (const t of flaps) {
      if (!Number.isInteger(t) || t <= prev || t >= end) throw new Error('bad flap');
      prev = t;
    }
    if (flaps[0] !== 0) throw new Error('bad flap');   // the tap that starts a flight is its first flap

    const s = create(hashSeed(data.token));
    let next = 0;
    while (!s.dead) {
      if (s.tick >= end) throw new Error('flight did not end where it says');
      const flap = next < flaps.length && flaps[next] === s.tick;
      if (flap) next++;
      step(s, flap);
    }
    if (s.tick !== end) throw new Error('flight did not end where it says');
    return { score: s.score, playedMs: Math.round((end / TICK_HZ) * 1000) };
  },
};
