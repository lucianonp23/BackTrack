import { MIN_ANSWERS_TO_CHANGE_LEVEL } from '../../../domain/math/scoring';
import {
  MATH_CHOICES, MATH_OPS, MATH_SYMBOL,
  type MathAnswer, type MathChoice, type MathRoundResult,
} from '../../../domain/math/types';
import type { AppContext } from '../../context';
import { el, els, setText } from '../../dom';
import { MathPlayView } from './mathPlay';

const NAMES = { add: 'Addition', sub: 'Subtraction', mul: 'Multiplication', div: 'Division', mixed: 'Mixed' } as const;

function title(accuracy: number, answered: number): string {
  if (answered === 0) return 'Time’s up!';
  if (accuracy === 100) return 'Flawless!';
  if (accuracy >= 90) return 'Sharp work!';
  if (accuracy >= 75) return 'Solid round.';
  return 'Keep practicing.';
}

export function setupMath(ctx: AppContext): void {
  const { store, router } = ctx;
  let lastChoice: MathChoice = 'mul';

  const play = new MathPlayView(router, (choice, answers) => void finish(choice, answers));

  function start(choice: MathChoice): void {
    lastChoice = choice;
    play.start(choice, { ...store.profile.mathLevels }, store.settings);
  }

  router.onShow('math', () => {
    for (const op of MATH_OPS) {
      el(`[data-math-level="${op}"]`).textContent = `Level ${store.profile.mathLevels[op]}`;
    }
  });

  els('[data-math-choice]').forEach((btn) => btn.addEventListener('click', () => {
    const choice = MATH_CHOICES.find((c) => c === btn.dataset['mathChoice']);
    if (choice) start(choice);
  }));

  el('#math-again').addEventListener('click', () => start(lastChoice));

  async function finish(choice: MathChoice, answers: MathAnswer[]): Promise<void> {
    const result = await store.recordMathRound(answers);
    showResult(choice, answers, result);
  }

  function showResult(choice: MathChoice, answers: readonly MathAnswer[], result: MathRoundResult): void {
    const correct = answers.filter((a) => a.correct).length;
    const accuracy = answers.length ? Math.round((correct / answers.length) * 100) : 0;
    const avgMs = answers.length ? answers.reduce((s, a) => s + a.responseMs, 0) / answers.length : 0;

    setText('#math-result-eyebrow', `Mental math · ${NAMES[choice]}`);
    setText('#math-result-title', title(accuracy, answers.length));
    setText('#math-res-correct', `${correct}/${answers.length}`);
    setText('#math-res-accuracy', answers.length ? `${accuracy}%` : '—');
    setText('#math-res-speed', answers.length ? `${(avgMs / 1000).toFixed(1)} s` : '—');

    const rows = MATH_OPS.flatMap((op) => {
      const r = result[op];
      if (!r) return [];
      const change = r.asked < MIN_ANSWERS_TO_CHANGE_LEVEL
        ? `<span class="change">Level ${r.level} · need ${MIN_ANSWERS_TO_CHANGE_LEVEL} answers</span>`
        : r.nextLevel > r.level ? `<span class="change up">Level ${r.level} → ${r.nextLevel}</span>`
        : r.nextLevel < r.level ? `<span class="change down">Level ${r.level} → ${r.nextLevel}</span>`
        : `<span class="change">Level ${r.level}</span>`;
      return [`<li><span class="math-op">${MATH_SYMBOL[op]}</span>`
        + `<span class="stat">${r.correct}/${r.asked} · ${r.percent}% · ${(r.avgResponseMs / 1000).toFixed(1)} s</span>${change}</li>`];
    });
    el('#math-res-levels').innerHTML = rows.join('') || '<li class="muted">No answers this round.</li>';
    router.show('math-result');
  }
}
