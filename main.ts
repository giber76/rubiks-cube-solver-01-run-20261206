// Rubik's Cube solver for make.fun (rubiks-cube-solver-01-run-20261206).
//
// Two-phase (Kociemba-style) solver, written fresh for this run: phase 1
// reaches the subgroup G1 (all edges and corners oriented, the four middle
// slice edges in the middle layer); phase 2 solves inside G1 with the ten
// moves U,U2,U',D,D2,D',R2,L2,F2,B2. All coordinates and pruning tables are
// generated at runtime (the repository is capped at 1 MiB, so no tables are
// shipped). The search is run in three whole-cube orientations (U/D, R/L,
// F/B as the phase-1 axis) and keeps the shortest solution found. Every
// budget is a deterministic node count, never the wall clock, so two runs
// of the program write byte-identical outputs.
//
// Cube model: Kociemba facelet order U,R,F,D,L,B; moves 0..17 = face*3+power
// (power 0 = quarter turn clockwise, 1 = half turn, 2 = counter-clockwise).
// Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB; edges UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six quarter-turn face moves as cubie deltas: for each destination
// position, which source cubie moves there and how its orientation changes.
// (Standard cube geometry; the kit's generator/subject/cube.mjs uses the same.)
const FACE_TURN = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

type Cubies = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function solvedCubies(): Cubies {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCubies(s: Cubies): Cubies {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}
// Apply one quarter turn of face `f` (0..5) in place.
function quarterTurn(s: Cubies, f: number): void {
  const t = FACE_TURN[f];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = s.cp[t.cp[i]]; co[i] = (s.co[t.cp[i]] + t.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = s.ep[t.ep[i]]; eo[i] = (s.eo[t.ep[i]] + t.eo[i]) % 2; }
  s.cp = cp; s.co = co; s.ep = ep; s.eo = eo;
}
function applyMove(s: Cubies, m: number): void {
  const reps = (m % 3) + 1;
  for (let k = 0; k < reps; k++) quarterTurn(s, (m / 3) | 0);
}
function applyMoves(s: Cubies, moves: number[]): void {
  for (const m of moves) applyMove(s, m);
}
function isSolved(s: Cubies): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// ---- facelets (Kociemba order, as the kit's cube.mjs documents) ----
const fpos = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fpos('U', 9), fpos('R', 1), fpos('F', 3)], [fpos('U', 7), fpos('F', 1), fpos('L', 3)],
  [fpos('U', 1), fpos('L', 1), fpos('B', 3)], [fpos('U', 3), fpos('B', 1), fpos('R', 3)],
  [fpos('D', 3), fpos('F', 9), fpos('R', 7)], [fpos('D', 1), fpos('L', 9), fpos('F', 7)],
  [fpos('D', 7), fpos('B', 9), fpos('L', 7)], [fpos('D', 9), fpos('R', 9), fpos('B', 7)],
];
const EDGE_FACELET = [
  [fpos('U', 6), fpos('R', 2)], [fpos('U', 8), fpos('F', 2)], [fpos('U', 4), fpos('L', 2)], [fpos('U', 2), fpos('B', 2)],
  [fpos('D', 6), fpos('R', 8)], [fpos('D', 2), fpos('F', 8)], [fpos('D', 4), fpos('L', 8)], [fpos('D', 8), fpos('B', 8)],
  [fpos('F', 6), fpos('R', 4)], [fpos('F', 4), fpos('L', 6)], [fpos('B', 6), fpos('L', 4)], [fpos('B', 4), fpos('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): Cubies | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubies();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}
function toFacelets(c: Cubies): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---- whole-cube rotations (for the multi-axis search) ----
// A facelet is placed in 3D with x toward R, y toward U, z toward F. Each
// facelet's (x,y,z) follows from its face picture: U rows run toward F and
// columns toward R; D rows run toward B; side faces' rows run downward and
// their columns run clockwise as seen from outside. A rotation is a 3x3
// matrix with entries in {0,+1,-1} and determinant +1; it sends a facelet at
// position p with outward normal n to position M p with normal M n.
function faceletCoords(face: number, r: number, c: number): [number, number, number] {
  // face 0=U 1=R 2=F 3=D 4=L 5=B
  switch (face) {
    case 0: return [c - 1, 1, r - 1];
    case 1: return [1, 1 - r, 1 - c];
    case 2: return [c - 1, 1 - r, 1];
    case 3: return [c - 1, -1, 1 - r];
    case 4: return [-1, 1 - r, c - 1];
    default: return [1 - c, 1 - r, -1];
  }
}
const FACE_NORMAL: [number, number, number][] = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
// index of the facelet at 3D position p with outward normal n
const COORD_INDEX = new Map<string, number>();
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
  const p = faceletCoords(f, r, c);
  const n = FACE_NORMAL[f];
  COORD_INDEX.set(p[0] + ',' + p[1] + ',' + p[2] + ',' + n[0] + ',' + n[1] + ',' + n[2], 9 * f + 3 * r + c);
}
function matVec(m: number[][], v: [number, number, number]): [number, number, number] {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}
// For a rotation matrix M: perm[i] = index of the facelet that facelet i
// moves to; invFace[f] = original face that ends up at position f (so a
// move on face f in the relabelled frame is a move on face invFace[f] in
// the original frame); newFace[f] = face the original face f is renamed to
// when the rotated cube is re-expressed in the fixed-centre convention
// (a whole-cube rotation moves the centres, so the rotated facelet string
// must be relabelled for the cubie model, which keeps centres fixed).
function rotationTables(M: number[][]): { perm: number[]; invFace: number[]; newFace: number[] } {
  const perm = new Array<number>(54);
  for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const i = 9 * f + 3 * r + c;
    const p = matVec(M, faceletCoords(f, r, c));
    const n = matVec(M, FACE_NORMAL[f]);
    perm[i] = COORD_INDEX.get(p[0] + ',' + p[1] + ',' + p[2] + ',' + n[0] + ',' + n[1] + ',' + n[2])!;
  }
  // invFace[f'] = original face that ends up at position f': normal n' came from M^-1 n'.
  // M^-1 = transpose for a rotation matrix.
  const invFace = new Array<number>(6);
  for (let f = 0; f < 6; f++) {
    const n = FACE_NORMAL[f];
    const src: [number, number, number] = [M[0][0] * n[0] + M[1][0] * n[1] + M[2][0] * n[2], M[0][1] * n[0] + M[1][1] * n[1] + M[2][1] * n[2], M[0][2] * n[0] + M[1][2] * n[1] + M[2][2] * n[2]];
    invFace[f] = FACE_NORMAL.findIndex((v) => v[0] === src[0] && v[1] === src[1] && v[2] === src[2]);
  }
  // newFace[f] = face the original face f is renamed to: its normal M n.
  const newFace = new Array<number>(6);
  for (let f = 0; f < 6; f++) {
    const n = matVec(M, FACE_NORMAL[f]);
    newFace[f] = FACE_NORMAL.findIndex((v) => v[0] === n[0] && v[1] === n[1] && v[2] === n[2]);
  }
  return { perm, invFace, newFace };
}
// The three axes: identity (U/D is the phase-1 axis), roll about F so R/L
// becomes the phase-1 axis, roll about R so F/B becomes the phase-1 axis.
const ROTATIONS = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[0, 1, 0], [-1, 0, 0], [0, 0, 1]], // (x,y,z) -> (y,-x,z): old L/R pair becomes the U/D axis
  [[1, 0, 0], [0, 0, 1], [0, -1, 0]], // (x,y,z) -> (x,z,-y): old F face to U position
].map(rotationTables);
function rotateFacelets(s: string, rot: number): string {
  const perm = ROTATIONS[rot].perm;
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  return out.join('');
}
// The rotated cube, re-expressed in the fixed-centre convention: rotate
// the stickers, then rename each face letter by the rotation (the face a
// sticker's centre moved to), so the centres read U,R,F,D,L,B again.
function relabelFacelets(s: string, rot: number): string {
  const rotated = rotateFacelets(s, rot);
  const nf = ROTATIONS[rot].newFace;
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[nf[FACES.indexOf(rotated[i])]];
  return out.join('');
}
// A move in the rotated frame (face f', power p) is the same physical turn
// as a move on the original cube's face invFace[f'] with the same power.
function unrotateMove(m: number, rot: number): number {
  return ROTATIONS[rot].invFace[(m / 3) | 0] * 3 + (m % 3);
}

// ---- coordinates ----
// twist: corner orientations as a base-3 number over the first 7 corners
// (2187 values); flip: edge orientations over the first 11 edges (2048);
// slice: which 4 of the 12 edge positions hold the middle-slice edges
// FR,FL,BL,BR, as a combination rank (495); corner permutation (40320);
// UD-edge permutation, the first 8 edges (40320); slice-edge permutation (24).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 4; k++) BINOM[n][k] = k > n ? 0 : k === 0 ? 1 : (BINOM[n - 1]?.[k - 1] ?? 0) + (BINOM[n - 1]?.[k] ?? 0);
}
function permIndex(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[p.length - 1 - i];
  }
  return idx;
}
function indexToPerm(idx: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p.push(avail.splice(q, 1)[0]);
  }
  return p;
}
// Rank of the 4 positions holding slice edges, flipped so the solved cube is 0.
function sliceIndex(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - (BINOM[pos[3]][4] + BINOM[pos[2]][3] + BINOM[pos[1]][2] + BINOM[pos[0]][1]);
}
function slicePositions(idx: number): number[] {
  idx = 494 - idx;
  let c3 = 11; while (BINOM[c3][4] > idx) c3--;
  idx -= BINOM[c3][4];
  let c2 = c3 - 1; while (BINOM[c2][3] > idx) c2--;
  idx -= BINOM[c2][3];
  let c1 = c2 - 1; while (BINOM[c1][2] > idx) c1--;
  idx -= BINOM[c1][2];
  let c0 = c1 - 1; while (BINOM[c0][1] > idx) c0--;
  return [c0, c1, c2, c3];
}
function twistIndex(co: number[]): number {
  let idx = 0;
  for (let i = 0; i < 7; i++) idx = idx * 3 + co[i];
  return idx;
}
function flipIndex(eo: number[]): number {
  let idx = 0;
  for (let i = 0; i < 11; i++) idx += eo[i] * (1 << i);
  return idx;
}
function twistFromIndex(idx: number): number[] {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = idx % 3; idx = (idx / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipFromIndex(idx: number): number[] {
  const eo = new Array<number>(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = (idx >> i) & 1; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
type Coords = { tw: number; fl: number; sl: number; cp: number; ep: number; sp: number };
function coordsOf(s: Cubies): Coords {
  return {
    tw: twistIndex(s.co),
    fl: flipIndex(s.eo),
    sl: sliceIndex(s.ep),
    cp: permIndex(s.cp),
    ep: permIndex(s.ep.slice(0, 8)),
    sp: permIndex(s.ep.slice(8).map((v) => v - 8)),
  };
}

// ---- move tables (built once, at runtime) ----
const P2MOVES = [0, 1, 2, 9, 10, 11, 13, 16, 7, 4]; // U,U2,U',D,D2,D',R2,L2,F2,B2
const P2_FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];
const P1_FACE = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5];

type Tables = {
  twM: Uint16Array; flM: Uint16Array; slM: Uint16Array;
  cpM: Uint16Array; epM: Uint16Array; spM: Uint16Array;
  pFS: Uint8Array; pTS: Uint8Array; pCS: Uint8Array; pES: Uint8Array;
};

function buildTables(): Tables {
  // Twist / flip / slice move tables over all 18 moves.
  const twM = new Uint16Array(2187 * 18);
  const base = solvedCubies();
  for (let i = 0; i < 2187; i++) {
    base.co = twistFromIndex(i);
    for (let m = 0; m < 18; m++) {
      const s = cloneCubies(base);
      applyMove(s, m);
      twM[i * 18 + m] = twistIndex(s.co);
    }
  }
  const flM = new Uint16Array(2048 * 18);
  for (let i = 0; i < 2048; i++) {
    base.eo = flipFromIndex(i);
    base.co = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let m = 0; m < 18; m++) {
      const s = cloneCubies(base);
      applyMove(s, m);
      flM[i * 18 + m] = flipIndex(s.eo);
    }
  }
  const slM = new Uint16Array(495 * 18);
  for (let i = 0; i < 495; i++) {
    const pos = slicePositions(i);
    const ep = new Array<number>(12);
    let u = 0;
    for (let p = 0; p < 12; p++) ep[p] = pos.includes(p) ? 8 + pos.indexOf(p) : u++;
    base.ep = ep;
    base.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let m = 0; m < 18; m++) {
      const s = cloneCubies(base);
      applyMove(s, m);
      slM[i * 18 + m] = sliceIndex(s.ep);
    }
  }
  // Phase-2 move tables over the 10 G1 moves.
  const cpM = new Uint16Array(40320 * 10);
  const epM = new Uint16Array(40320 * 10);
  const spM = new Uint16Array(24 * 10);
  for (let i = 0; i < 40320; i++) {
    const perm = indexToPerm(i, 8);
    base.cp = perm.slice();
    base.co = [0, 0, 0, 0, 0, 0, 0, 0];
    base.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    base.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 10; k++) {
      const s = cloneCubies(base);
      applyMove(s, P2MOVES[k]);
      cpM[i * 10 + k] = permIndex(s.cp);
    }
    base.ep = perm.concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) {
      const s = cloneCubies(base);
      applyMove(s, P2MOVES[k]);
      epM[i * 10 + k] = permIndex(s.ep.slice(0, 8));
    }
  }
  for (let i = 0; i < 24; i++) {
    const perm = indexToPerm(i, 4).map((v) => v + 8);
    base.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(perm);
    base.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let k = 0; k < 10; k++) {
      const s = cloneCubies(base);
      applyMove(s, P2MOVES[k]);
      spM[i * 10 + k] = permIndex(s.ep.slice(8).map((v) => v - 8));
    }
  }
  // Pruning tables by breadth-first search from the solved coordinate.
  const prune = (tabA: Uint16Array, sizeA: number, tabB: Uint16Array, sizeB: number, nMoves: number): Uint8Array => {
    const n = sizeA * sizeB;
    const dist = new Uint8Array(n).fill(255);
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    dist[0] = 0;
    queue[tail++] = 0;
    while (head < tail) {
      const cur = queue[head++];
      const d = dist[cur];
      const a = (cur / sizeB) | 0;
      const b = cur % sizeB;
      const baseA = a * nMoves;
      const baseB = b * nMoves;
      for (let m = 0; m < nMoves; m++) {
        const idx = tabA[baseA + m] * sizeB + tabB[baseB + m];
        if (dist[idx] === 255) { dist[idx] = d + 1; queue[tail++] = idx; }
      }
    }
    return dist;
  };
  return {
    twM, flM, slM, cpM, epM, spM,
    pFS: prune(flM, 2048, slM, 495, 18),
    pTS: prune(twM, 2187, slM, 495, 18),
    pCS: prune(cpM, 40320, spM, 24, 10),
    pES: prune(epM, 40320, spM, 24, 10),
  };
}

// ---- deterministic pseudo-random move orders ----
// A fixed-seed generator (mulberry32) shuffles the 18 moves; a different
// order per depth level and per restart spreads the phase-1 solutions the
// depth-first search collects across the tree instead of clustering them
// behind one shared prefix.
let rngState = 0x5eed1234;
function rnd(): number {
  rngState |= 0; rngState = (rngState + 0x6d2b79f5) | 0;
  let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function shuffledOrder(): number[] {
  const o: number[] = [];
  for (let m = 0; m < 18; m++) o.push(m);
  for (let j = 17; j > 0; j--) {
    const k = (rnd() * (j + 1)) | 0;
    const tmp = o[j]; o[j] = o[k]; o[k] = tmp;
  }
  return o;
}
// A few hand orders: faces in cyclic order, starting at each face.
const FACE_ORDERS: number[][] = [];
for (let s = 0; s < 6; s++) {
  const o: number[] = [];
  for (let fi = 0; fi < 6; fi++) for (let p = 0; p < 3; p++) o.push(((fi + s) % 6) * 3 + p);
  FACE_ORDERS.push(o);
}

// ---- search state (module level, one cube at a time) ----
let T: Tables;
let nodeBudget = 0; // nodes left for this cube (phase 1 + phase 2 together)
function h1(tw: number, fl: number, sl: number): number {
  const a = T.pFS[fl * 495 + sl];
  const b = T.pTS[tw * 495 + sl];
  return a > b ? a : b;
}
function h2(cp: number, ep: number, sp: number): number {
  const a = T.pCS[cp * 24 + sp];
  const b = T.pES[ep * 24 + sp];
  return a > b ? a : b;
}

// Phase 1: depth-first search for states in G1 (tw=fl=sl=0) at exactly
// `limit` moves, collecting up to `maxSol` solutions. `orders` is a list of
// move orders; the search cycles through them by depth so the solutions it
// finds are spread out. Stops early when the node budget runs out.
function collectPhase1(tw0: number, fl0: number, sl0: number, limit: number, maxSol: number, orders: number[][]): { sols: number[][]; nodes: number } {
  const sols: number[][] = [];
  let nodes = 0;
  const path = new Int8Array(16);
  const tw = new Int16Array(16), fl = new Int16Array(16), sl = new Int16Array(16);
  tw[0] = tw0; fl[0] = fl0; sl[0] = sl0;
  const dfs = (depth: number, prevFace: number): void => {
    if (sols.length >= maxSol || nodes >= nodeBudget) return;
    nodes++;
    const rem = limit - depth;
    if (tw[depth] === 0 && fl[depth] === 0 && sl[depth] === 0) {
      sols.push(Array.from(path.slice(0, depth)));
      return;
    }
    if (rem === 0) return;
    if (h1(tw[depth], fl[depth], sl[depth]) > rem) return;
    const order = orders[depth % orders.length];
    for (let oi = 0; oi < 18; oi++) {
      const m = order[oi];
      if (P1_FACE[m] === prevFace) continue;
      path[depth] = m;
      tw[depth + 1] = T.twM[tw[depth] * 18 + m];
      fl[depth + 1] = T.flM[fl[depth] * 18 + m];
      sl[depth + 1] = T.slM[sl[depth] * 18 + m];
      dfs(depth + 1, P1_FACE[m]);
      if (sols.length >= maxSol || nodes >= nodeBudget) return;
    }
  };
  dfs(0, -1);
  return { sols, nodes };
}

// Phase 2: iterative-deepening search inside G1 for the shortest solution
// of the given G1 state, capped at `maxDepth` and at the node budget.
// Returns the phase-2 moves (as move numbers) or null.
function solvePhase2(cp0: number, ep0: number, sp0: number, maxDepth: number): { moves: number[] | null; nodes: number } {
  let nodes = 0;
  let foundDepth = -1;
  const cp = new Int32Array(20), ep = new Int32Array(20), sp = new Int16Array(20);
  const path = new Int8Array(20);
  cp[0] = cp0; ep[0] = ep0; sp[0] = sp0;
  const h0 = h2(cp0, ep0, sp0);
  const dfs = (depth: number, limit: number, prevFace: number): boolean => {
    if (nodes >= nodeBudget) return false;
    nodes++;
    const rem = limit - depth;
    if (cp[depth] === 0 && ep[depth] === 0 && sp[depth] === 0) { foundDepth = depth; return true; }
    if (rem === 0) return false;
    if (h2(cp[depth], ep[depth], sp[depth]) > rem) return false;
    for (let k = 0; k < 10; k++) {
      if (P2_FACE[k] === prevFace) continue;
      path[depth] = k;
      cp[depth + 1] = T.cpM[cp[depth] * 10 + k];
      ep[depth + 1] = T.epM[ep[depth] * 10 + k];
      sp[depth + 1] = T.spM[sp[depth] * 10 + k];
      if (dfs(depth + 1, limit, P2_FACE[k])) return true;
      if (nodes >= nodeBudget) return false;
    }
    return false;
  };
  for (let limit = h0; limit <= maxDepth; limit++) {
    foundDepth = -1;
    if (dfs(0, limit, -1)) {
      const moves: number[] = [];
      for (let i = 0; i < foundDepth; i++) moves.push(P2MOVES[path[i]]);
      return { moves, nodes };
    }
    if (nodes >= nodeBudget) break;
  }
  return { moves: null, nodes };
}

// ---- one cube, all three axes ----
// Budget (nodes) per cube; tuned so the whole set runs well inside the 60 s
// wall on this machine and on the grader's slower one. The binding limits
// are the sampling counts below, not this cap; it is a safety net.
const NODES_PER_CUBE = 200000000;
const STOP_LEN = 17; // stop searching a cube once a solution this short is found
const P2_NODES_PER_CAND = 400000; // node cap for one candidate's phase-2 search

function solveCube(cube: Cubies): number[] | null {
  nodeBudget = NODES_PER_CUBE;
  let best: number[] | null = null;
  let bestLen = 99;
  // Try the axes in order; later axes only run while the best is still long.
  for (let rot = 0; rot < 3; rot++) {
    if (bestLen <= STOP_LEN) break;
    if (nodeBudget <= 0) break;
    const facelets = toFacelets(cube);
    const rcube = rot === 0 ? cube : fromFacelets(relabelFacelets(facelets, rot))!;
    const c0 = coordsOf(rcube);
    const h = h1(c0.tw, c0.fl, c0.sl);
    // Collect phase-1 solutions. Volume matters: the G1 states whose
    // phase-2 distance is short are rare, so collect thousands, cycling
    // the move order by depth so the solutions found are spread across
    // the tree instead of clustered behind one shared prefix.
    const candLists: { limit: number; sols: number[][] }[] = [];
    let dmin = -1;
    for (let limit = h; limit <= 12; limit++) {
      const r = collectPhase1(c0.tw, c0.fl, c0.sl, limit, 400, [FACE_ORDERS[0]]);
      nodeBudget -= r.nodes;
      if (r.sols.length > 0) { dmin = limit; candLists.push({ limit, sols: r.sols }); break; }
      if (nodeBudget <= 0) break;
    }
    if (dmin >= 0 && nodeBudget > 0) {
      const orders: number[][] = [];
      for (let i = 0; i < 6; i++) orders.push(FACE_ORDERS[i]);
      for (let i = 0; i < 60; i++) orders.push(shuffledOrder());
      const r = collectPhase1(c0.tw, c0.fl, c0.sl, dmin, 4000, orders);
      nodeBudget -= r.nodes;
      if (r.sols.length > 0) candLists.push({ limit: dmin, sols: r.sols });
    }
    if (dmin >= 0 && nodeBudget > 0) {
      for (let extra = 1; extra <= 2; extra++) {
        const limit = dmin + extra;
        if (limit > 12 || nodeBudget <= 0) break;
        const orders: number[][] = [];
        for (let i = 0; i < 3; i++) orders.push(FACE_ORDERS[i]);
        for (let i = 0; i < 30; i++) orders.push(shuffledOrder());
        const r = collectPhase1(c0.tw, c0.fl, c0.sl, limit, 2000, orders);
        nodeBudget -= r.nodes;
        if (r.sols.length > 0) candLists.push({ limit, sols: r.sols });
      }
    }
    if (dmin >= 0 && nodeBudget > 0) {
      // Depth 13 for extra diversity (a G1 state first reached at depth 13
      // can still carry a short phase 2).
      const orders: number[][] = [];
      for (let i = 0; i < 20; i++) orders.push(shuffledOrder());
      const r = collectPhase1(c0.tw, c0.fl, c0.sl, 13, 1500, orders);
      nodeBudget -= r.nodes;
      if (r.sols.length > 0) candLists.push({ limit: 13, sols: r.sols });
    }
    if (candLists.length === 0) continue;
    // Dedupe by G1 state, rank by the lower bound d1 + h2.
    const cands: { p1: number[]; d1: number; lb: number; c: Coords }[] = [];
    const seen = new Set<number>();
    for (const { limit, sols } of candLists) {
      for (const p1 of sols) {
        const s = cloneCubies(rcube);
        applyMoves(s, p1);
        const c = coordsOf(s);
        const key = (c.cp * 40320 + c.ep) * 24 + c.sp;
        if (seen.has(key)) continue;
        seen.add(key);
        cands.push({ p1, d1: limit, lb: limit + h2(c.cp, c.ep, c.sp), c });
      }
    }
    cands.sort((a, b) => a.lb - b.lb);
    for (const cand of cands) {
      if (cand.lb >= bestLen) break; // sorted: nothing later can beat the best
      if (nodeBudget <= 0) break;
      const maxD2 = best ? bestLen - cand.d1 - 1 : 12;
      if (maxD2 < h2(cand.c.cp, cand.c.ep, cand.c.sp)) continue;
      // Cap one candidate's phase-2 search so a single hard G1 state cannot
      // eat the cube's whole budget; the cap is per candidate, the budget
      // is shared across candidates.
      const before = nodeBudget;
      nodeBudget = Math.min(nodeBudget, P2_NODES_PER_CAND);
      const r = solvePhase2(cand.c.cp, cand.c.ep, cand.c.sp, maxD2);
      nodeBudget = before - r.nodes;
      if (r.moves === null) continue;
      const len = cand.d1 + r.moves.length;
      if (len < bestLen) {
        // Map the solution back to the original cube's frame and verify it.
        const sol = cand.p1.concat(r.moves).map((m) => (rot === 0 ? m : unrotateMove(m, rot)));
        const check = cloneCubies(cube);
        applyMoves(check, sol);
        if (isSolved(check)) {
          best = sol;
          bestLen = len;
          if (bestLen <= STOP_LEN) break;
        }
      }
    }
  }
  return best;
}

// ---- entrypoint ----
const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

T = buildTables();
for (const id of readdirSync(IN_DIR).sort()) {
  const facelets = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  const moves = cube ? solveCube(cube) : null;
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
