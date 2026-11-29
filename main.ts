// Rubik's Cube solver: a two-phase solver (Kociemba) written from scratch.
// Reads /input/<id>/cube.txt (54-letter Kociemba facelet string) and writes
// /output/<id>/solution.txt (moves separated by spaces, half-turn metric).
// Deterministic: fixed node budgets, no clock, no randomness, no network.
// Phase 1 reaches the subgroup H (oriented corners/edges, middle edges in the
// middle layer); phase 2 solves within H. Pruning tables are built at startup
// by breadth-first search from the move definitions, so nothing is shipped
// as a lookup table and the program stays far under the 1 MiB repo cap.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Faces U, R, F, D, L, B. Move number m = face * 3 + power:
// power 0 = quarter turn clockwise, 1 = half turn, 2 = counter-quarter.
const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);
// Phase-2 moves: any turn of U or D, half turns of R, L, F, B.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
// Opposite face pairs (for search pruning): U<->D, R<->L, F<->B.
const OPPOSITE = [3, 4, 5, 0, 1, 2];

// The six face turns as cubie permutations and orientation changes.
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR. cp[to]/ep[to] name the cubie now at `to`.
// (The kit's subject model: the face turns only.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose move a then move b into one move table.
function composeMove(a, b) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
// The 18 moves: each face turn applied 1, 2 or 3 times.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let m = BASIC[f];
  MOVES.push(m);
  m = composeMove(m, BASIC[f]); MOVES.push(m);
  m = composeMove(m, BASIC[f]); MOVES.push(m);
}
// Inverse of move m: same face, power 2 - power (a quarter turn inverts to
// a counter-quarter, a half turn to itself).
const INVERSE = [];
for (let m = 0; m < 18; m++) INVERSE.push((m - (m % 3)) + (2 - (m % 3)));

// A cube state: cp/co (8 corners), ep/eo (12 edges).
function solvedState() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneState(s) {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}
function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}
// Scratch buffers so applying a move allocates nothing.
const TMP = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
function applyMove(s, m) {
  const mv = MOVES[m];
  const cp = s.cp; const co = s.co; const ep = s.ep; const eo = s.eo;
  for (let i = 0; i < 8; i++) { TMP.cp[i] = cp[mv.cp[i]]; TMP.co[i] = (co[mv.cp[i]] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { TMP.ep[i] = ep[mv.ep[i]]; TMP.eo[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = TMP.cp[i]; co[i] = TMP.co[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = TMP.ep[i]; eo[i] = TMP.eo[i]; }
}

// Facelet positions (0-based) of each corner and edge, Kociemba order.
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = [['U', 'R', 'F'], ['U', 'F', 'L'], ['U', 'L', 'B'], ['U', 'B', 'R'], ['D', 'F', 'R'], ['D', 'L', 'F'], ['D', 'B', 'L'], ['D', 'R', 'B']];
const EDGE_COLOR = [['U', 'R'], ['U', 'F'], ['U', 'L'], ['U', 'B'], ['D', 'R'], ['D', 'F'], ['D', 'L'], ['D', 'B'], ['F', 'R'], ['F', 'L'], ['B', 'L'], ['B', 'R']];

// Parse a 54-letter facelet string into a cubie state. Corner orientation is
// the index of the facelet holding the U/D colour; an edge is unflipped when
// its first colour (U/D for the eight U/D edges, F/B for the four middle
// edges) sits on its first facelet.
function parseFacelets(s) {
  const st = solvedState();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CORNER_COLOR[k][0] === a && CORNER_COLOR[k][1] === b && CORNER_COLOR[k][2] === c) { j = k; break; }
    st.cp[i] = j; st.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = -1; let o = 0;
    for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; break; }
    if (j < 0) { for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; break; } o = 1; }
    st.ep[i] = j; st.eo[i] = o;
  }
  return st;
}

// ---- Coordinates ----
// twist: corner orientations as a base-3 number over the first 7 corners.
// flip: edge orientations as a base-2 number over the first 11 edges.
// slice: combination index of the 4 middle edges (FR, FL, BL, BR) among the
// 12 edge positions. cornerPerm / edgePerm: factorial-number-system index of
// the corner permutation / the permutation of the 8 U/D edges. slicePerm:
// factorial index of the 4 middle edges among the middle positions.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function twistOf(st) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + st.co[i];
  return t;
}
function flipOf(st) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + st.eo[i];
  return f;
}
function sliceOf(st) {
  // Combination index of the 4 middle edges, mirrored so the solved cube
  // (middle edges at positions 8, 9, 10, 11) has index 0: rank the mirrored
  // positions q = 11 - p from the top.
  const pos = [];
  for (let i = 0; i < 12; i++) if (st.ep[i] >= 8) pos.push(i);
  return binom(11 - pos[3], 1) + binom(11 - pos[2], 2) + binom(11 - pos[1], 3) + binom(11 - pos[0], 4);
}
function permIndexOf(arr, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function cornerPermOf(st) { return permIndexOf(st.cp, 8); }
function edgePermOf(st) {
  const a = [];
  for (let i = 0; i < 8; i++) a.push(st.ep[i]);
  return permIndexOf(a, 8);
}
function slicePermOf(st) {
  const a = [];
  for (let i = 8; i < 12; i++) a.push(st.ep[i] - 8);
  return permIndexOf(a, 4);
}
function decodeTwist(t) {
  const st = solvedState();
  for (let i = 6; i >= 0; i--) { st.co[i] = t % 3; t = (t / 3) | 0; }
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += st.co[i];
  st.co[7] = (3 - (sum % 3)) % 3;
  return st;
}
function decodeFlip(f) {
  const st = solvedState();
  for (let i = 10; i >= 0; i--) { st.eo[i] = f % 2; f = (f / 2) | 0; }
  let sum = 0;
  for (let i = 0; i < 11; i++) sum += st.eo[i];
  st.eo[11] = sum % 2;
  return st;
}
function decodeSlice(s) {
  const st = solvedState();
  const q = [];
  let rest = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (binom(p + 1, k) <= rest) p++;
    q.push(p);
    rest -= binom(p, k);
  }
  q.sort((a, b) => a - b);
  const pos = [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
  const others = [];
  for (let i = 0; i < 12; i++) if (!pos.includes(i)) others.push(i);
  const mid = [8, 9, 10, 11];
  for (let i = 0; i < 4; i++) st.ep[pos[i]] = mid[i];
  for (let i = 0; i < 8; i++) st.ep[others[i]] = i;
  return st;
}
function decodePerm(idx, n, base) {
  const arr = [];
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(base + i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    arr.push(pool.splice(q, 1)[0]);
  }
  return arr;
}
function decodeCornerPerm(idx) {
  const st = solvedState();
  st.cp = decodePerm(idx, 8, 0);
  return st;
}
function decodeEdgePerm(idx) {
  const st = solvedState();
  const a = decodePerm(idx, 8, 0);
  for (let i = 0; i < 8; i++) st.ep[i] = a[i];
  return st;
}
function decodeSlicePerm(idx) {
  const st = solvedState();
  const a = decodePerm(idx, 4, 8);
  for (let i = 0; i < 4; i++) st.ep[8 + i] = a[i];
  return st;
}

// ---- Move tables (derived by applying moves to decoded coordinates) ----
function buildMoveTable(size, decode, encode) {
  const tab = new Int32Array(size * 18);
  for (let x = 0; x < size; x++) {
    const st = decode(x);
    for (let m = 0; m < 18; m++) {
      const c = cloneState(st);
      applyMove(c, m);
      tab[x * 18 + m] = encode(c);
    }
  }
  return tab;
}
const twistMove = buildMoveTable(2187, decodeTwist, twistOf);
const flipMove = buildMoveTable(2048, decodeFlip, flipOf);
const sliceMove = buildMoveTable(495, decodeSlice, sliceOf);
const cornerPermMove = buildMoveTable(40320, decodeCornerPerm, cornerPermOf);
const edgePermMove = buildMoveTable(40320, decodeEdgePerm, edgePermOf);
const slicePermMove = buildMoveTable(24, decodeSlicePerm, slicePermOf);
// Phase-2 move tables use only the 10 phase-2 moves, re-indexed 0..9.
function restrictMoveTable(full, size) {
  const tab = new Int32Array(size * 10);
  for (let x = 0; x < size; x++) for (let k = 0; k < 10; k++) tab[x * 10 + k] = full[x * 18 + P2_MOVES[k]];
  return tab;
}
const cornerPermMove2 = restrictMoveTable(cornerPermMove, 40320);
const edgePermMove2 = restrictMoveTable(edgePermMove, 40320);
const slicePermMove2 = restrictMoveTable(slicePermMove, 24);

// ---- Pruning tables: BFS distances from solved, Int8 with -1 unknown ----
function bfsPrune2(sizeA, sizeB, moveA, moveB, nMoves) {
  const size = sizeA * sizeB;
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0; let tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const x = queue[head++];
    const d = dist[x];
    const a = (x / sizeB) | 0;
    const b = x % sizeB;
    for (let m = 0; m < nMoves; m++) {
      const y = moveA[a * nMoves + m] * sizeB + moveB[b * nMoves + m];
      if (dist[y] < 0) { dist[y] = d + 1; queue[tail++] = y; }
    }
  }
  return dist;
}
// Combined phase-1 pruning: (slice, twist) and (slice, flip).
const sliceTwistPrune = bfsPrune2(495, 2187, sliceMove, twistMove, 18);
const sliceFlipPrune = bfsPrune2(495, 2048, sliceMove, flipMove, 18);
// Phase-2 pruning: combined tables (corner permutation, slice permutation)
// and (U/D edge permutation, slice permutation). Each combined distance
// dominates the distances of its parts, so the search prunes far harder.
const cornerSlicePrune = bfsPrune2(40320, 24, cornerPermMove2, slicePermMove2, 10);
const edgeSlicePrune = bfsPrune2(40320, 24, edgePermMove2, slicePermMove2, 10);

// ---- Search ----
// Node budgets are fixed counts (never the clock), so two runs agree byte
// for byte. Counters are shared across a whole set of 10 cubes.
let nodesLeft = 0;
let searchAborted = false;

function h1(twist, flip, slice) {
  const a = sliceTwistPrune[slice * 2187 + twist];
  const b = sliceFlipPrune[slice * 2048 + flip];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  const a = cornerSlicePrune[cp * 24 + sp];
  const b = edgeSlicePrune[ep * 24 + sp];
  return a > b ? a : b;
}

// Phase-1 depth-first search. Collects up to `limit` solutions of exactly
// `depth` moves into `out` (each: { moves, state }). Returns the count found.
// The cubie state `s` and the coordinates are updated in place and undone.
function dfsPhase1(s, twist, flip, slice, depth, path, prevFace, prevPrevFace, out, limit) {
  if (searchAborted) return 0;
  if (--nodesLeft < 0) { searchAborted = true; return 0; }
  if (depth === 0) {
    if (twist === 0 && flip === 0 && slice === 0) {
      out.push({ moves: path.slice(), state: cloneState(s) });
      return 1;
    }
    return 0;
  }
  if (h1(twist, flip, slice) > depth) return 0;
  let found = 0;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPPOSITE[prevFace] && face === prevPrevFace) continue;
    const nt = twistMove[twist * 18 + m];
    const nf = flipMove[flip * 18 + m];
    const ns = sliceMove[slice * 18 + m];
    applyMove(s, m);
    path.push(m);
    found += dfsPhase1(s, nt, nf, ns, depth - 1, path, face, prevFace, out, limit);
    path.pop();
    applyMove(s, INVERSE[m]);
    if (searchAborted) return found;
    if (found >= limit) return found;
  }
  return found;
}

// Phase-2 depth-first search over the 10 phase-2 moves. Returns the first
// (shortest, by iterative deepening) solution of at most `cap` moves, or
// null. Coordinates are carried as indices and updated through the tables.
function dfsPhase2(cp, ep, sp, depth, path, prevFace, prevPrevFace) {
  if (searchAborted) return false;
  if (--nodesLeft < 0) { searchAborted = true; return false; }
  if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
  if (h2(cp, ep, sp) > depth) return false;
  // Try the moves that look most promising first (lowest resulting
  // heuristic); ties keep the fixed move order, so the run stays
  // deterministic.
  const cands = [];
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPPOSITE[prevFace] && face === prevPrevFace) continue;
    const ncp = cornerPermMove2[cp * 10 + k];
    const nep = edgePermMove2[ep * 10 + k];
    const nsp = slicePermMove2[sp * 10 + k];
    cands.push([h2(ncp, nep, nsp), k, ncp, nep, nsp]);
  }
  cands.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  for (const cand of cands) {
    const m = P2_MOVES[cand[1]];
    const face = (m / 3) | 0;
    path.push(m);
    if (dfsPhase2(cand[2], cand[3], cand[4], depth - 1, path, face, prevFace)) return true;
    path.pop();
    if (searchAborted) return false;
  }
  return false;
}
function solvePhase2(cp, ep, sp, cap) {
  const start = h2(cp, ep, sp);
  for (let d = start; d <= cap; d++) {
    const path = [];
    searchAborted = false;
    if (dfsPhase2(cp, ep, sp, d, path, -1, -1)) return path;
    if (searchAborted) return null;
  }
  return null;
}

// ---- Solve one cube ----
// Budgets are fixed node counts per cube / per phase-2 call, so the run is
// deterministic and the 60 s wall is respected by work, not by the clock.
const P1_LIMIT = 500;
const P2_ATTEMPTS_PER_CUBE = 60;
const NODES_PER_CUBE = 8000000;

// Merge adjacent same-face moves (U U -> U2, U2 U2 -> nothing) and collapse
// U D U -> U2 D (opposite faces commute). Repeats to a fixpoint; the result
// is never longer and still solves the cube.
function simplifyMoves(moves) {
  let arr = moves.slice();
  let changed = true;
  while (changed) {
    changed = false;
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const m = arr[i];
      const face = (m / 3) | 0;
      if (out.length > 0) {
        const prev = out[out.length - 1];
        const pface = (prev / 3) | 0;
        if (pface === face) {
          const total = ((prev % 3) + 1) + ((m % 3) + 1);
          out.pop();
          if (total % 4 !== 0) out.push(face * 3 + (total % 4) - 1);
          changed = true;
          continue;
        }
      }
      out.push(m);
    }
    arr = out;
    for (let i = 0; i + 2 < arr.length; i++) {
      const f0 = (arr[i] / 3) | 0;
      const f1 = (arr[i + 1] / 3) | 0;
      const f2 = (arr[i + 2] / 3) | 0;
      if (f0 === f2 && f1 === OPPOSITE[f0]) {
        const total = ((arr[i] % 3) + 1) + ((arr[i + 2] % 3) + 1);
        const merged = total % 4 === 0 ? [] : [f0 * 3 + (total % 4) - 1];
        arr = arr.slice(0, i).concat(merged, [arr[i + 1]], arr.slice(i + 3));
        changed = true;
        break;
      }
    }
  }
  return arr;
}

function solveCube(facelets) {
  const s0 = parseFacelets(facelets);
  if (isSolved(s0)) return [];
  const t0 = twistOf(s0);
  const f0 = flipOf(s0);
  const sl0 = sliceOf(s0);
  const startH = h1(t0, f0, sl0);
  // One shared node budget per cube: phase-1 enumeration and every
  // phase-2 call draw from it, so the whole set stays inside the wall.
  searchAborted = false;
  nodesLeft = NODES_PER_CUBE;
  let best = null;
  let bestLen = Infinity;
  let d1min = -1;
  // Try phase-1 depths from the heuristic bound upward until solutions
  // appear, then two depths deeper: a longer phase 1 can land on an H
  // state with a much shorter phase 2. Phase-2 is tried best-first
  // (shortest lower bound first), so the budget goes to the most
  // promising H states and the incumbent improves fast.
  for (let d1 = startH; d1 <= 12; d1++) {
    const out = [];
    const s = cloneState(s0);
    searchAborted = false;
    dfsPhase1(s, t0, f0, sl0, d1, [], -1, -1, out, P1_LIMIT);
    if (d1min < 0 && out.length > 0) d1min = d1;
    const ranked = [];
    const seen = new Set();
    for (const sol of out) {
      const cp = cornerPermOf(sol.state);
      const ep = edgePermOf(sol.state);
      const sp = slicePermOf(sol.state);
      // Different phase-1 paths can land on the same H state; solve each
      // distinct state once.
      const key = cp * 967680 + ep * 24 + sp;
      if (seen.has(key)) continue;
      seen.add(key);
      ranked.push([d1 + h2(cp, ep, sp), sol, cp, ep, sp]);
    }
    ranked.sort((a, b) => a[0] - b[0]);
    let attempts = 0;
    for (const rank of ranked) {
      const sol = rank[1];
      if (rank[0] >= bestLen) continue;
      if (attempts >= P2_ATTEMPTS_PER_CUBE) break;
      attempts++;
      const cap = bestLen === Infinity ? 18 : bestLen - 1 - d1;
      searchAborted = false;
      const p2 = solvePhase2(rank[2], rank[3], rank[4], cap);
      if (p2 !== null) {
        const total = simplifyMoves(sol.moves.concat(p2));
        if (total.length < bestLen) { best = total; bestLen = total.length; }
      }
      if (nodesLeft <= 0) break;
    }
    if (searchAborted && out.length === 0) break;
    if (d1min >= 0 && d1 >= d1min + 2) break;
    if (nodesLeft <= 0) break;
  }
  return best;
}

// ---- Main: one run over the whole set ----
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(facelets) ?? [];
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
