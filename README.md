# rubiks-cube-solver — Two-phase Rubik's Cube solver

[![Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/rdpratama/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/rdpratama/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A two-phase (Kociemba) Rubik's Cube solver, written from scratch, that
answers a whole set of 10 scrambled cubes in one run. It reads
`/input/<id>/cube.txt` (54-letter Kociemba facelet string) and writes
`/output/<id>/solution.txt` (moves separated by spaces, half-turn metric).

How it works: the solver keeps the cube in cubie form (corner/edge
permutation and orientation) and derives every table it needs at startup
from the six face turns — nothing is shipped as a lookup table, so the
whole entry stays far under the 1 MiB cap. Phase 1 reaches the subgroup H
(oriented corners and edges, middle edges in the middle layer) using
combined slice/twist and slice/flip pruning tables built by
breadth-first search. Phase 2 solves within H using combined
corner/slice and edge/slice pruning tables, with moves tried in
heuristic order. For each cube it tries up to 500 phase-1 solutions at
the minimal depth and two depths deeper, best-first by lower bound, and
keeps the shortest total; a fixed node budget per cube (never the clock)
keeps the run deterministic and inside the 60 s wall.

Practice set (kit's `grade-local`, two executions, byte-identical):
**622,181** of 1,000,000 — 10/10 answered, mean solution 20.5 moves
(16–22 per cube). The house baseline (two-phase 1.0.0) scores 564,967
on the same set.

Built for the make.fun bounty
[rubiks-cube-solver-01-run-20261129](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).
