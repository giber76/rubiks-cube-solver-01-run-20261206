# Rubik's Cube solver — make.fun, 6 December 2026

A two-phase (Kociemba-style) solver for the
[Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/competitions/rubiks-cube-solver-01-run-20261206)
bounty. One program answers all 10 cubes of a set in a single run, inside
the 60-second wall budget.

## How it works

- **Phase 1** reaches the subgroup G1 (all corners and edges oriented, the
  four middle-slice edges in the middle layer), searching with iterative
  deepening and pruning tables (twist/flip/slice) generated at runtime.
- **Phase 2** solves inside G1 with the ten moves U, U2, U', D, D2, D',
  R2, L2, F2, B2, again by iterative deepening with pruning tables
  (corner/edge permutation + slice permutation).
- The search runs in **three whole-cube orientations** (U/D, R/L, F/B as
  the phase-1 axis) and keeps the shortest solution found. Phase-1
  solutions are sampled in the thousands, cycling the move order by depth
  so the G1 states collected are spread across the tree; each candidate is
  ranked by its lower bound and solved in phase 2 with a per-candidate
  node cap.
- Every budget is a **deterministic node count**, never the wall clock, so
  two runs of the program write byte-identical outputs. All coordinates
  and pruning tables are generated at runtime (the repository is capped at
  1 MiB, so no tables are shipped).

## Local grade (practice set)

- Score **647,940** / 1,000,000 (passed, 10/10 answered)
- Solution lengths: 21, 20, 21, 20, 19, 19, 21, 19, 20, 21
  (mean 20.1; par is 14–16)
- House baseline (two-phase 1.0.0) on the same set: ~573,000
- Wall time: ~15 s for the whole set on this machine (limit 60 s)

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` for every instance. Node 22, no dependencies,
no network, no clock reads.

## Licence

MIT.
