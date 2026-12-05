import { describe, expect, it } from 'vitest';
import { createProblemSource, generateProblem } from '../src/domain/math/generator';
import {
  MIN_ANSWERS_TO_CHANGE_LEVEL, applyMathResult, defaultMathLevels, nextMathLevel, scoreMathRound,
} from '../src/domain/math/scoring';
import { MATH_OPS, MAX_MATH_LEVEL, type MathAnswer, type MathOp, type MathProblem } from '../src/domain/math/types';
import { LocalStorageRepository } from '../src/data/localStorageRepository';
import { parseSnapshot } from '../src/data/schema';
import { AppStore } from '../src/state/appStore';
import { MemoryStorage } from './helpers';

function seeded(seed: number): () => number {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const evaluate = ({ op, a, b }: MathProblem): number =>
  op === 'add' ? a + b : op === 'sub' ? a - b : op === 'mul' ? a * b : a / b;

describe('generateProblem', () => {
  it('always produces a correct, non-negative integer answer at every level', () => {
    const rand = seeded(42);
    for (const op of MATH_OPS) {
      for (let level = 1; level <= MAX_MATH_LEVEL; level++) {
        for (let i = 0; i < 500; i++) {
          const p = generateProblem(op, level, rand);
          expect(p.answer).toBe(evaluate(p));
          expect(Number.isInteger(p.answer)).toBe(true);
          expect(p.answer).toBeGreaterThanOrEqual(0);
          if (op === 'div') expect(p.b).toBeGreaterThanOrEqual(2);
        }
      }
    }
  });

  it('starts easy and gets harder', () => {
    const rand = seeded(7);
    const maxOperand = (op: MathOp, level: number) =>
      Math.max(...Array.from({ length: 300 }, () => { const p = generateProblem(op, level, rand); return Math.max(p.a, p.b); }));
    expect(maxOperand('add', 1)).toBeLessThanOrEqual(9);
    expect(maxOperand('mul', 1)).toBeLessThanOrEqual(5);
    expect(maxOperand('add', 8)).toBeGreaterThan(maxOperand('add', 1) * 100);
  });
});

describe('createProblemSource', () => {
  it('does not repeat a problem within a round when the range allows it', () => {
    const next = createProblemSource('mul', { ...defaultMathLevels(), mul: 2 }, seeded(3));
    const keys = Array.from({ length: 40 }, () => { const p = next(); return `${p.a}x${p.b}`; });
    expect(new Set(keys).size).toBe(40);
  });

  it('mixed mode uses every operation, each at its own level', () => {
    const levels = { add: 1, sub: 2, mul: 3, div: 4 };
    const next = createProblemSource('mixed', levels, seeded(9));
    const ops = new Set(Array.from({ length: 80 }, () => next().op));
    expect([...ops].sort()).toEqual(['add', 'div', 'mul', 'sub']);
  });
});

const answer = (op: MathOp, correct: boolean, ms = 2000): MathAnswer => ({
  problem: { op, a: 1, b: 1, answer: 2 }, given: correct ? 2 : 3, correct, responseMs: ms,
});
const many = (op: MathOp, right: number, wrong: number) => [
  ...Array.from({ length: right }, () => answer(op, true)),
  ...Array.from({ length: wrong }, () => answer(op, false)),
];

describe('math levelling', () => {
  it('uses the n-back thresholds: >= 90 % up, < 75 % down', () => {
    expect(nextMathLevel(3, 90, 10)).toBe(4);
    expect(nextMathLevel(3, 89, 10)).toBe(3);
    expect(nextMathLevel(3, 74, 10)).toBe(2);
    expect(nextMathLevel(1, 0, 10)).toBe(1);
    expect(nextMathLevel(MAX_MATH_LEVEL, 100, 10)).toBe(MAX_MATH_LEVEL);
  });

  it('needs enough answers before moving a level', () => {
    expect(nextMathLevel(3, 100, MIN_ANSWERS_TO_CHANGE_LEVEL - 1)).toBe(3);
    expect(nextMathLevel(3, 0, MIN_ANSWERS_TO_CHANGE_LEVEL - 1)).toBe(3);
  });

  it('scores each operation separately in a mixed round', () => {
    const levels = { add: 2, sub: 2, mul: 3, div: 1 };
    const result = scoreMathRound([...many('add', 10, 0), ...many('mul', 2, 8), ...many('div', 2, 0)], levels);
    expect(result.add).toMatchObject({ level: 2, nextLevel: 3, asked: 10, correct: 10, percent: 100 });
    expect(result.mul).toMatchObject({ level: 3, nextLevel: 2, percent: 20 });
    expect(result.div).toMatchObject({ nextLevel: 1, asked: 2 });
    expect(result.sub).toBeUndefined();
    expect(applyMathResult(levels, result)).toEqual({ add: 3, sub: 2, mul: 2, div: 1 });
  });
});

describe('math levels persistence', () => {
  it('keeps only the reached levels, resumes them, and leaves n-back data alone', async () => {
    const storage = new MemoryStorage();
    const store = await AppStore.open(new LocalStorageRepository(storage));
    await store.recordMathRound(many('mul', 10, 0));
    await store.recordMathRound(many('mul', 9, 1));

    expect(store.profile.mathLevels).toEqual({ add: 1, sub: 1, mul: 3, div: 1 });
    expect(store.rounds).toHaveLength(0);
    expect(store.profile.challengeStart).toBeNull();

    const reopened = await AppStore.open(new LocalStorageRepository(storage));
    expect(reopened.profile.mathLevels.mul).toBe(3);
  });

  it('defaults and clamps math levels from stored data', () => {
    const read = (mathLevels: unknown) => parseSnapshot({ schemaVersion: 2, profile: { mathLevels }, rounds: [] }).profile.mathLevels;
    expect(read(undefined)).toEqual({ add: 1, sub: 1, mul: 1, div: 1 });
    expect(read({ add: 4, mul: 99, div: 'x', sub: -3 })).toEqual({ add: 4, sub: 1, mul: MAX_MATH_LEVEL, div: 1 });
  });
});
