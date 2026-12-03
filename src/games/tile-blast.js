// Tile Blast: the game sends the list of moves it made, and the whole game is
// replayed here. The pieces come from a random sequence seeded by the game's
// ticket, so the server deals exactly the pieces the player was dealt and can
// check every move and work out the score itself.
//
// Keep these in step with the tile-blast repo:
//   js/config.js  (BOARD_SIZE, COLORS count, BASE_SHAPES, TRAY_SIZE, SQUARE_PATTERN_SIZE)
//   js/random.js  (seed hashing and the random number generator)
//   js/pieces.js  (rotations and how a random piece is picked)
//   js/board.js   (which patterns explode)

const BOARD_SIZE = 6;
const COLOR_COUNT = 4;
const TRAY_SIZE = 3;
const SQUARE = 3;                // any 3x3 block counts as a pattern
const MAX_MOVES = 20000;
const MIN_MS_PER_MOVE = 150;     // a game can't average faster than this per piece

const BASE_SHAPES = [
  [[0, 0], [0, 1]],
  [[0, 0], [0, 1], [0, 2]],
  [[0, 0], [0, 1], [0, 2], [0, 3]],
  [[0, 0], [0, 1], [1, 0], [1, 1]],
  [[0, 0], [1, 0], [1, 1]],
  [[0, 0], [1, 0], [2, 0], [2, 1]],
  [[0, 1], [1, 1], [2, 1], [2, 0]],
  [[0, 0], [0, 1], [1, 1], [1, 2]],
  [[0, 1], [0, 2], [1, 0], [1, 1]],
];

// ---------- Random pieces (same as js/random.js and js/pieces.js) ----------

// FNV-1a: turns the ticket into a 32-bit starting state
function hashSeed(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h | 0;
}

// mulberry32: a small, fast generator with its whole state in one integer
function nextRandom(rng) {
  rng.s = (rng.s + 0x6d2b79f5) | 0;
  let t = rng.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function normalize(cells) {
  const minRow = Math.min(...cells.map(([r]) => r));
  const minCol = Math.min(...cells.map(([, c]) => c));
  return cells.map(([r, c]) => [r - minRow, c - minCol]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

const SHAPES = BASE_SHAPES.map((base) => {
  const variants = [];
  const seen = new Set();
  let shape = normalize(base);
  for (let i = 0; i < 4; i++) {
    const key = JSON.stringify(shape);
    if (!seen.has(key)) { seen.add(key); variants.push(shape); }
    shape = normalize(shape.map(([r, c]) => [c, -r]));
  }
  return variants;
});

function randomPiece(rng) {
  const variants = SHAPES[Math.floor(nextRandom(rng) * SHAPES.length)];
  const cells = variants[Math.floor(nextRandom(rng) * variants.length)];
  const color = Math.floor(nextRandom(rng) * COLOR_COUNT);
  return { cells, color };
}

const deal = (rng) => Array.from({ length: TRAY_SIZE }, () => randomPiece(rng));

// ---------- Board (same as js/board.js) ----------

function canPlace(grid, cells, row, col) {
  return cells.every(([dr, dc]) => {
    const r = row + dr, c = col + dc;
    return r >= 0 && c >= 0 && r < BOARD_SIZE && c < BOARD_SIZE && grid[r][c] === -1;
  });
}

function fitsAnywhere(grid, cells) {
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) if (canPlace(grid, cells, r, c)) return true;
  }
  return false;
}

const PATTERNS = (() => {
  const n = BOARD_SIZE, idx = [...Array(n).keys()], out = [];
  for (const r of idx) out.push(idx.map((c) => [r, c]));
  for (const c of idx) out.push(idx.map((r) => [r, c]));
  out.push(idx.map((i) => [i, i]));
  out.push(idx.map((i) => [i, n - 1 - i]));
  for (let r0 = 0; r0 <= n - SQUARE; r0++) {
    for (let c0 = 0; c0 <= n - SQUARE; c0++) {
      const block = [];
      for (let r = r0; r < r0 + SQUARE; r++) for (let c = c0; c < c0 + SQUARE; c++) block.push([r, c]);
      out.push(block);
    }
  }
  return out;
})();

// Number of squares that explode (every square in any completely filled pattern)
function explode(grid) {
  const hit = new Set();
  for (const cells of PATTERNS) {
    if (cells.every(([r, c]) => grid[r][c] !== -1)) for (const [r, c] of cells) hit.add(r * BOARD_SIZE + c);
  }
  for (const k of hit) grid[Math.floor(k / BOARD_SIZE)][k % BOARD_SIZE] = -1;
  return hit.size;
}

export default {
  maxEntries: 100,

  // A run lives on the player's device and can be paused for as long as they
  // like (phone locked, tab closed, back tomorrow), so its ticket has to last.
  ticketHours: 24 * 30,

  /**
   * Replay a game and return its score, or throw if it breaks the rules.
   * data.token: the game's ticket (it seeds the pieces)
   * data.moves: [[traySlot, row, col, ms], ...] in order, where ms is the
   *             time since the game started. The game must end with the
   *             board locked (no piece in the tray fits anywhere).
   */
  score(data) {
    const moves = data.moves;
    if (typeof data.token !== 'string' || !data.token) throw new Error('no ticket');
    if (!Array.isArray(moves) || moves.length === 0 || moves.length > MAX_MOVES) throw new Error('bad record');

    const rng = { s: hashSeed(data.token) };
    const grid = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(-1));
    let tray = deal(rng);
    let score = 0, mult = 1, lastT = 0;

    for (const move of moves) {
      if (!Array.isArray(move) || move.length !== 4) throw new Error('bad move');
      const [slot, row, col, t] = move;
      if (![slot, row, col].every(Number.isInteger)) throw new Error('bad move');
      if (typeof t !== 'number' || !(t >= lastT)) throw new Error('bad timing');
      lastT = t;
      const piece = tray[slot];
      if (!piece) throw new Error('no piece in that slot');
      if (!canPlace(grid, piece.cells, row, col)) throw new Error("piece doesn't fit there");

      for (const [dr, dc] of piece.cells) grid[row + dr][col + dc] = piece.color;
      tray[slot] = null;
      const blasted = explode(grid);
      score += blasted * mult;
      mult += blasted;
      if (tray.every((p) => !p)) tray = deal(rng);
    }

    if (tray.some((p) => p && fitsAnywhere(grid, p.cells))) throw new Error('game not finished');
    if (lastT < moves.length * MIN_MS_PER_MOVE) throw new Error('too fast');
    return { score, playedMs: lastT };
  },
};
