import type { Profile, ProgressSnapshot, Round, Settings } from '../domain/types';

/**
 * Persistence boundary for a user's progress. The app only talks to this
 * interface, so storage can change without touching UI or game code:
 *
 *   LocalStorageRepository   this device only
 *   SyncedRepository         the same, plus background sync with an account
 *
 * Writes apply before the first `await`: calling two of them in a row stores
 * both, with no moment in between where only one is visible.
 */
export interface ProgressRepository {
  load(): Promise<ProgressSnapshot>;
  appendRound(round: Round): Promise<void>;
  saveProfile(profile: Profile): Promise<void>;
  saveSettings(settings: Settings): Promise<void>;
  /** Replace everything, e.g. after an import. */
  replace(snapshot: ProgressSnapshot): Promise<void>;
  clear(): Promise<void>;
  /** Called when the progress changed without the app asking: another device or another tab. */
  onExternalChange?(listener: (snapshot: ProgressSnapshot) => void): void;
}
