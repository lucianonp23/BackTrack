import type { Random } from '../engine';
import { clampMathLevel } from './scoring';
import { MATH_OPS, type MathChoice, type MathLevels, type MathOp, type MathProblem } from './types';

type Range = readonly [min: number, max: number];
type Operands = readonly [a: Range, b: Range];

// Operand ranges per level (index 0 = level 1).
// Subtraction and division are built from these by inversion, so their
// results are always non-negative integers.
const SUM_TABLE: readonly Operands[] = [
  [[1, 9], [1, 9]],
  [[10, 20], [1, 9]],
  [[10, 50], [10, 50]],
  [[10, 99], [10, 99]],
  [[100, 499], [10, 99]],
  [[100, 999], [100, 999]],
  [[1000, 4999], [100, 999]],
  [[1000, 9999], [1000, 9999]],
];

const PRODUCT_TABLE: readonly Operands[] = [
  [[1, 5], [1, 5]],
  [[2, 10], [2, 10]],
  [[11, 20], [2, 9]],
  [[21, 99], [2, 9]],
  [[11, 30], [11, 20]],
  [[21, 99], [11, 30]],
  [[100, 999], [2, 9]],
  [[100, 999], [11, 30]],
];


const between = ([min, max]: Range, rand: Random): number => min + Math.floor(rand() * (max - min + 1));

function operands(table: readonly Operands[], level: number, rand: Random): [number, number] {
  const [ra, rb] = table[clampMathLevel(level) - 1]!;
  // Randomise which operand comes first so "big + small" and "small + big" both appear.
  const x = between(ra, rand);
  const y = between(rb, rand);
  return rand() < 0.5 ? [x, y] : [y, x];
}

export function generateProblem(op: MathOp, level: number, rand: Random = Math.random): MathProblem {
  switch (op) {
    case 'add': {
      const [a, b] = operands(SUM_TABLE, level, rand);
      return { op, a, b, answer: a + b };
    }
    case 'sub': {
      // (x + y) − y = x: never negative, same difficulty band as addition.
      const [x, y] = operands(SUM_TABLE, level, rand);
      return { op, a: x + y, b: y, answer: x };
    }
    case 'mul': {
      const [a, b] = operands(PRODUCT_TABLE, level, rand);
      return { op, a, b, answer: a * b };
    }
    case 'div': {
      // (x × y) ÷ y = x: always exact. Divisor kept >= 2 so "÷ 1" never appears.
      let [x, y] = operands(PRODUCT_TABLE, level, rand);
      if (y < 2) [x, y] = [y, Math.max(2, x)];
      return { op, a: x * y, b: y, answer: x };
    }
  }
}

const keyOf = (p: MathProblem): string => `${p.op}:${p.a}:${p.b}`;
const MAX_ATTEMPTS = 25;

/**
 * Endless problem source for one round. Mixed mode picks a random operation
 * each time, at that operation's own level. Avoids repeating a problem within
 * the round when the level's range allows it.
 */
export function createProblemSource(choice: MathChoice, levels: MathLevels, rand: Random = Math.random): () => MathProblem {
  const seen = new Set<string>();
  return () => {
    let problem!: MathProblem;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const op = choice === 'mixed' ? MATH_OPS[Math.floor(rand() * MATH_OPS.length)]! : choice;
      problem = generateProblem(op, levels[op], rand);
      if (!seen.has(keyOf(problem))) break;
    }
    seen.add(keyOf(problem));
    return problem;
  };
}
