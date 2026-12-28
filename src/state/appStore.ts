// Single source of truth for the running app. Views read from it and call its
// actions; it applies domain rules and persists through the repository.

import { clampLevel, dayKey, nextLevel } from '../domain/engine';
import { applyMathResult, scoreMathRound } from '../domain/math/scoring';
import type { MathAnswer, MathRoundResult } from '../domain/math/types';
import type { LetterMode, Profile, ProgressSnapshot, Round, RoundScore, Settings } from '../domain/types';
import { newId } from '../data/ids';
import type { ProgressRepository } from '../data/repository';
import { emptySnapshot, parseSnapshot } from '../data/schema';

export interface RoundInput {
  level: number;
  score: RoundScore;
  speed: number;
  scientific: boolean;
  letterMode: LetterMode;
}

/** Settings as the game should apply them: scientific mode locks the protocol defaults. */
export function effectiveSettings(s: Settings): Settings {
  return s.scientific ? { ...s, instantFeedback: false, levelControls: false, speed: 1 } : s;
}

/**
 * Timestamp for a change to something last changed at `previous`. Always later,
 * even if this device's clock is behind the one that made the previous change:
 * the most recent write wins, and a deliberate change must not lose to its past.
 */
const changedAfter = (previous: string): string =>
  new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();

/** `external` is true when the change came from another device or tab, not from this app's own actions. */
export type StoreListener = (external: boolean) => void;

export class AppStore {
  private readonly listeners = new Set<StoreListener>();

  private constructor(
    private readonly repo: ProgressRepository,
    private data: ProgressSnapshot,
  ) {}

  static async open(repo: ProgressRepository): Promise<AppStore> {
    const store = new AppStore(repo, await repo.load());
    repo.onExternalChange?.((snapshot) => {
      store.data = snapshot;
      store.emit(true);
    });
    return store;
  }

  get snapshot(): Readonly<ProgressSnapshot> { return this.data; }
  get profile(): Readonly<Profile> { return this.data.profile; }
  get settings(): Readonly<Settings> { return this.data.settings; }
  get rounds(): readonly Round[] { return this.data.rounds; }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(external = false): void {
    this.listeners.forEach((l) => l(external));
  }

  /** Store a finished round and apply the levelling rule. */
  async recordRound(input: RoundInput, at: Date = new Date()): Promise<Round> {
    const day = dayKey(at);
    const round: Round = {
      id: newId(),
      createdAt: at.toISOString(),
      day,
      level: input.level,
      nextLevel: nextLevel(input.level, input.score.visual.percent, input.score.audio.percent),
      speed: input.speed,
      scientific: input.scientific,
      letterMode: input.letterMode,
      visual: input.score.visual,
      audio: input.score.audio,
    };
    this.data.rounds.push(round);
    this.data.profile = {
      ...this.data.profile,
      level: round.nextLevel,
      challengeStart: this.data.profile.challengeStart ?? day,
      updatedAt: changedAfter(this.data.profile.updatedAt),
    };
    // Both start before any await, so a sync can't slip in between them.
    await Promise.all([this.repo.appendRound(round), this.repo.saveProfile(this.data.profile)]);
    this.emit();
    return round;
  }

  /**
   * Finish a mental-math round. Only the reached level per operation is kept:
   * no round history, and nothing here touches n-back rounds or streaks.
   */
  async recordMathRound(answers: readonly MathAnswer[]): Promise<MathRoundResult> {
    const result = scoreMathRound(answers, this.data.profile.mathLevels);
    await this.updateProfile({ mathLevels: applyMathResult(this.data.profile.mathLevels, result) });
    return result;
  }

  /** Manual level override (the "Level controls" setting). */
  async setLevel(level: number): Promise<void> {
    await this.updateProfile({ level: clampLevel(level) });
  }

  async markTutorialSeen(): Promise<void> {
    if (!this.data.profile.tutorialSeen) await this.updateProfile({ tutorialSeen: true });
  }

  async startNewChallenge(at: Date = new Date()): Promise<void> {
    await this.updateProfile({ challengeStart: dayKey(at) });
  }

  async updateSettings(patch: Partial<Omit<Settings, 'updatedAt'>>): Promise<void> {
    this.data.settings = { ...this.data.settings, ...patch, updatedAt: changedAfter(this.data.settings.updatedAt) };
    await this.repo.saveSettings(this.data.settings);
    this.emit();
  }

  /** Replace all data from an export file. Throws SnapshotError on invalid input. */
  async importData(json: unknown): Promise<ProgressSnapshot> {
    const next = parseSnapshot(json);
    this.data = next;
    await this.repo.replace(next);
    this.emit();
    return next;
  }

  exportData(): ProgressSnapshot {
    return structuredClone(this.data);
  }

  async reset(): Promise<void> {
    this.data = emptySnapshot();
    await this.repo.clear();
    this.emit();
  }

  private async updateProfile(patch: Partial<Omit<Profile, 'updatedAt'>>): Promise<void> {
    this.data.profile = { ...this.data.profile, ...patch, updatedAt: changedAfter(this.data.profile.updatedAt) };
    await this.repo.saveProfile(this.data.profile);
    this.emit();
  }
}
