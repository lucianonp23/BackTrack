// Mental-math side game. Independent of the n-back: it only persists one level
// per operation (no round history), and never counts toward streaks.

export type MathOp = 'add' | 'sub' | 'mul' | 'div';
/** What the player picked: one operation, or a mix of all four. */
export type MathChoice = MathOp | 'mixed';

export const MATH_OPS: readonly MathOp[] = ['add', 'sub', 'mul', 'div'];
export const MATH_CHOICES: readonly MathChoice[] = [...MATH_OPS, 'mixed'];

export const MATH_SYMBOL: Record<MathOp, string> = { add: '+', sub: '−', mul: '×', div: '÷' };

export const MIN_MATH_LEVEL = 1;
export const MAX_MATH_LEVEL = 8;
export const MATH_ROUND_MS = 60_000;

export type MathLevels = Record<MathOp, number>;

export interface MathProblem {
  op: MathOp;
  a: number;
  b: number;
  answer: number;
}

/** One answered problem within a round. */
export interface MathAnswer {
  problem: MathProblem;
  given: number;
  correct: boolean;
  responseMs: number;
}

export interface MathOpResult {
  level: number;
  nextLevel: number;
  asked: number;
  correct: number;
  percent: number;
  avgResponseMs: number;
}

export type MathRoundResult = Partial<Record<MathOp, MathOpResult>>;
