import { LEVEL_DOWN_THRESHOLD, LEVEL_UP_THRESHOLD } from '../engine';
import {
  MATH_OPS, MAX_MATH_LEVEL, MIN_MATH_LEVEL,
  type MathAnswer, type MathLevels, type MathOp, type MathOpResult, type MathRoundResult,
} from './types';

/**
 * Fewer answers than this for an operation in one round is too little
 * evidence to move its level (e.g. a mixed round where ÷ came up twice).
 */
export const MIN_ANSWERS_TO_CHANGE_LEVEL = 5;

export const clampMathLevel = (level: number): number =>
  Math.min(MAX_MATH_LEVEL, Math.max(MIN_MATH_LEVEL, Math.round(level)));

/** Same thresholds as the n-back: >= 90 % up, < 75 % down, otherwise stay. */
export function nextMathLevel(level: number, percent: number, answered: number): number {
  if (answered < MIN_ANSWERS_TO_CHANGE_LEVEL) return level;
  if (percent >= LEVEL_UP_THRESHOLD) return clampMathLevel(level + 1);
  if (percent < LEVEL_DOWN_THRESHOLD) return clampMathLevel(level - 1);
  return level;
}

/** Score a finished round per operation. Operations that never came up are omitted. */
export function scoreMathRound(answers: readonly MathAnswer[], levels: MathLevels): MathRoundResult {
  const result: MathRoundResult = {};
  for (const op of MATH_OPS) {
    const mine = answers.filter((a) => a.problem.op === op);
    if (mine.length === 0) continue;
    const correct = mine.filter((a) => a.correct).length;
    const percent = Math.round((correct / mine.length) * 100);
    const level = levels[op];
    result[op] = {
      level,
      nextLevel: nextMathLevel(level, percent, mine.length),
      asked: mine.length,
      correct,
      percent,
      avgResponseMs: Math.round(mine.reduce((s, a) => s + a.responseMs, 0) / mine.length),
    } satisfies MathOpResult;
  }
  return result;
}

/** Levels after applying a round's outcome. */
export function applyMathResult(levels: MathLevels, result: MathRoundResult): MathLevels {
  const next = { ...levels };
  for (const op of Object.keys(result) as MathOp[]) next[op] = result[op]!.nextLevel;
  return next;
}

export const defaultMathLevels = (): MathLevels => ({ add: 1, sub: 1, mul: 1, div: 1 });
