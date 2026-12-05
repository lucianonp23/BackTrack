// One timed mental-math round: shows problems, takes keypad/keyboard input and
// reports the answers. Knows nothing about levels beyond what it's handed.

import { createProblemSource } from '../../../domain/math/generator';
import {
  MATH_ROUND_MS, MATH_SYMBOL,
  type MathAnswer, type MathChoice, type MathLevels, type MathProblem,
} from '../../../domain/math/types';
import type { Settings } from '../../../domain/types';
import { keepScreenOn, releaseScreen } from '../../../services/wakeLock';
import { confirmDialog, el, els, isDialogOpen, setText, toast } from '../../dom';
import type { Router } from '../../router';

const MAX_DIGITS = 6;
const CORRECT_PAUSE_MS = 250;
/** Long enough to read the right answer; the clock keeps running, so mistakes cost time. */
const WRONG_PAUSE_MS = 1300;
const TICK_MS = 100;
const LOW_TIME_MS = 10_000;

interface ActiveMathRound {
  choice: MathChoice;
  levels: MathLevels;
  settings: Settings;
  next: () => MathProblem;
  problem: MathProblem;
  shownAt: number;
  deadline: number;
  input: string;
  locked: boolean;
  answers: MathAnswer[];
  timers: ReturnType<typeof setTimeout>[];
  ticker: ReturnType<typeof setInterval>;
}

export const formatProblem = ({ op, a, b }: MathProblem): string => `${a} ${MATH_SYMBOL[op]} ${b}`;

export class MathPlayView {
  private round: ActiveMathRound | null = null;
  private interrupted = false;
  private readonly problemEl = el('#math-problem');

  constructor(
    private readonly router: Router,
    private readonly onFinish: (choice: MathChoice, answers: MathAnswer[]) => void,
  ) {
    els<HTMLButtonElement>('#keypad [data-key]').forEach((btn) =>
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.press(btn.dataset['key']!);
      }));
    el('#math-abort').addEventListener('click', () => void this.abort());
    document.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('visibilitychange', () => this.onVisibilityChange());
  }

  get playing(): boolean {
    return this.round !== null;
  }

  start(choice: MathChoice, levels: MathLevels, settings: Settings): void {
    const next = createProblemSource(choice, levels);
    const now = performance.now();
    this.round = {
      choice, levels, settings, next,
      problem: next(), shownAt: now, deadline: now + MATH_ROUND_MS,
      input: '', locked: false, answers: [], timers: [],
      ticker: setInterval(() => this.tick(), TICK_MS),
    };
    setText('#math-title', choice === 'mixed' ? 'Mixed' : `${MATH_SYMBOL[choice]} · Level ${levels[choice]}`);
    this.updateScore();
    this.showProblem();
    this.tick();
    this.router.show('math-play');
    void keepScreenOn();
  }

  private showProblem(): void {
    const r = this.round!;
    r.input = '';
    r.locked = false;
    r.shownAt = performance.now();
    this.problemEl.classList.remove('correct', 'wrong');
    setText('#math-question', formatProblem(r.problem));
    setText('#math-input', '');
    setText('#math-feedback', '');
    el('#math-feedback').classList.remove('wrong');
  }

  private tick(): void {
    const r = this.round;
    if (!r) return;
    const left = Math.max(0, r.deadline - performance.now());
    const timer = el('#math-timer');
    timer.textContent = String(Math.ceil(left / 1000));
    timer.classList.toggle('low', left <= LOW_TIME_MS);
    el('#math-time-bar').style.width = `${(left / MATH_ROUND_MS) * 100}%`;
    // Time's up: an answer still being typed doesn't count.
    if (left === 0) this.finish();
  }

  private press(key: string): void {
    const r = this.round;
    if (!r || r.locked) return;
    if (key === 'ok') return this.submit();
    if (key === 'back') r.input = r.input.slice(0, -1);
    else if (/^\d$/.test(key) && r.input.length < MAX_DIGITS) r.input = r.input === '0' ? key : r.input + key;
    setText('#math-input', r.input);
  }

  private submit(): void {
    const r = this.round!;
    if (r.input === '') return;
    const given = Number(r.input);
    const correct = given === r.problem.answer;
    r.answers.push({ problem: r.problem, given, correct, responseMs: Math.round(performance.now() - r.shownAt) });
    r.locked = true;
    this.updateScore();

    this.problemEl.classList.add(correct ? 'correct' : 'wrong');
    const feedback = el('#math-feedback');
    feedback.classList.toggle('wrong', !correct);
    // Wrong: the typed answer stays on screen struck through, with the right one below.
    feedback.textContent = correct ? '✓' : `${formatProblem(r.problem)} = ${r.problem.answer}`;
    if (!correct && r.settings.haptics) navigator.vibrate?.(30);

    r.timers.push(setTimeout(() => {
      if (this.round !== r) return;
      r.problem = r.next();
      this.showProblem();
    }, correct ? CORRECT_PAUSE_MS : WRONG_PAUSE_MS));
  }

  private updateScore(): void {
    const r = this.round!;
    const correct = r.answers.filter((a) => a.correct).length;
    setText('#math-score', `${correct} correct`);
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.round || e.repeat || isDialogOpen()) return;
    if (/^\d$/.test(e.key)) this.press(e.key);
    else if (e.key === 'Backspace') this.press('back');
    else if (e.key === 'Enter') this.press('ok');
    else if (e.key === 'Escape') void this.abort();
    else return;
    e.preventDefault();
  }

  /** Stop the round; returns it if one was running. */
  private halt(): ActiveMathRound | null {
    const r = this.round;
    if (!r) return null;
    clearInterval(r.ticker);
    r.timers.forEach(clearTimeout);
    releaseScreen();
    this.round = null;
    return r;
  }

  private async abort(): Promise<void> {
    const r = this.halt();
    if (!r) return;
    if (await confirmDialog('Stop this round? Your level won’t change.', 'Stop round')) {
      this.router.show('math');
      return;
    }
    this.start(r.choice, r.levels, r.settings);
  }

  private onVisibilityChange(): void {
    if (document.hidden) {
      if (this.halt()) {
        this.interrupted = true;
        this.router.show('math');
      }
    } else if (this.interrupted) {
      this.interrupted = false;
      toast('Your round was interrupted, so it wasn’t counted.');
    }
  }

  private finish(): void {
    const r = this.halt();
    if (r) this.onFinish(r.choice, r.answers);
  }
}
