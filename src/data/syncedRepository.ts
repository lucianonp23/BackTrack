// Local-first storage with background sync. Every change is written to the
// device first; the network only ever works from what is already stored there.

import type { Profile, ProgressSnapshot, Round, Settings } from '../domain/types';
import { ApiError, MAX_ROUNDS_PER_POST, MAX_ROUNDS_PER_REPLACE } from './api';
import type { Account, ApiClient } from './api';
import { isSendable, profileToSend, roundToSend, settingsToSend } from './contract';
import type { KeyValueStore, LocalStorageRepository } from './localStorageRepository';
import { addAnonymous, equal, fromRemote, pull } from './merge';
import type { ProgressRepository } from './repository';
import { ParkedProgress, SyncStateStore, hasUnsent, initialState } from './syncState';
import type { Session, SyncState } from './syncState';

export interface SyncStatus {
  session: Session;
  /** Whose progress is on this device, even after signing out. */
  email: string | null;
  phase: 'idle' | 'syncing' | 'offline' | 'error';
  /** Changes on this device that the account doesn't have yet. */
  pending: number;
  lastSyncedAt: string | null;
}

type ProgressApi = Pick<ApiClient, 'me' | 'load' | 'appendRounds' | 'saveProfile' | 'saveSettings' | 'replace' | 'clear'>;
/** Runs one task at a time, across tabs where the browser allows it. */
export type Lock = <T>(task: () => Promise<T>) => Promise<T>;

export interface SyncOptions {
  storage: KeyValueStore | null;
  lock?: Lock;
}

/** Groups bursts such as dragging the speed slider. */
const CHANGE_DELAY_MS = 1000;
const FIRST_RETRY_MS = 15_000;
const MAX_RETRY_MS = 5 * 60_000;

/** The progress was replaced while a request was travelling, so its answer no longer applies. */
class Superseded extends Error {}

/**
 * Writes update memory and storage before their first `await`, so the app and
 * the sync loop never see half a change.
 */
export class SyncedRepository implements ProgressRepository {
  private readonly state: SyncStateStore;
  private readonly parked: ParkedProgress;
  private readonly lock: Lock;
  private readonly statusListeners = new Set<() => void>();
  private onExternal: (snapshot: ProgressSnapshot) => void = () => {};

  private phase: SyncStatus['phase'] = 'idle';
  /** Changes whenever answers to requests already sent must be ignored. */
  private epoch = 0;
  private running: Promise<void> | null = null;
  private wanted = false;
  private wantsPull = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryMs = FIRST_RETRY_MS;

  constructor(
    private readonly local: LocalStorageRepository,
    private readonly api: ProgressApi,
    { storage, lock = oneAtATime() }: SyncOptions,
  ) {
    this.state = new SyncStateStore(storage);
    this.parked = new ParkedProgress(storage);
    this.lock = lock;
  }

  // --- ProgressRepository -------------------------------------------------

  load(): Promise<ProgressSnapshot> {
    return this.local.load();
  }

  onExternalChange(listener: (snapshot: ProgressSnapshot) => void): void {
    this.onExternal = listener;
  }

  // The queue is written before the data: an id without its round is skipped
  // later, but a round missing from the queue would look erased elsewhere.

  async appendRound(round: Round): Promise<void> {
    if (this.owned) this.state.update({ rounds: [...this.state.current.rounds, round.id] });
    await this.afterChange(this.local.appendRound(round));
  }

  async saveProfile(profile: Profile): Promise<void> {
    if (this.owned) this.state.update({ profile: true });
    await this.afterChange(this.local.saveProfile(profile));
  }

  async saveSettings(settings: Settings): Promise<void> {
    if (this.owned) this.state.update({ settings: true });
    await this.afterChange(this.local.saveSettings(settings));
  }

  async replace(snapshot: ProgressSnapshot): Promise<void> {
    if (!this.disownIfSignedOut()) {
      this.state.update({ replace: 'import', rounds: snapshot.rounds.map((r) => r.id), profile: true, settings: true });
    }
    this.epoch++;
    await this.afterChange(this.local.replace(snapshot));
  }

  async clear(): Promise<void> {
    if (!this.disownIfSignedOut()) {
      this.state.update({ replace: 'clear', rounds: [], profile: false, settings: false });
    }
    this.epoch++;
    await this.afterChange(this.local.clear());
  }

  /** Progress on this device belongs to an account, so changes to it are queued. */
  private get owned(): boolean {
    return this.state.current.account !== null;
  }

  /**
   * After signing out, erasing or importing is about this device only. Queueing
   * it would destroy the account's progress at the next login.
   */
  private disownIfSignedOut(): boolean {
    if (this.state.current.session !== 'none') return false;
    this.state.update({ ...initialState(), signingIn: this.state.current.signingIn });
    this.parked.clear();
    return true;
  }

  private async afterChange(saved: Promise<void>): Promise<void> {
    if (this.enabled) this.schedule(CHANGE_DELAY_MS, false);
    this.emitStatus();
    await saved;
  }

  // --- Account ------------------------------------------------------------

  get status(): SyncStatus {
    const { session, account, lastSyncedAt } = this.state.current;
    return { session, email: account?.email ?? null, phase: this.phase, pending: this.countPending(), lastSyncedAt };
  }

  subscribe(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Requests that change who is signed in must not overlap a sync: it would write to the wrong account. */
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    return this.lock(task);
  }

  /** Call when a login may have happened or is about to. Remembered across page loads. */
  expectSignIn(): void {
    this.state.update({ signingIn: true });
  }

  /** The login was given up: stop asking the server who we are. */
  cancelSignIn(): void {
    this.state.update({ signingIn: false });
  }

  /** Progress stays, marked as belonging to the account that left. */
  signedOut(): void {
    this.epoch++;
    this.stopTimer();
    this.phase = 'idle';
    this.state.update({ session: 'none', signingIn: false });
    this.emitStatus();
  }

  /** Progress stays on this device and belongs to nobody. */
  accountDeleted(): void {
    const id = this.state.current.account?.id;
    this.state.update(initialState());
    if (id) this.parked.remove(id);
    this.signedOut();
  }

  // --- Sync ---------------------------------------------------------------

  private get enabled(): boolean {
    return this.state.current.session === 'active' || this.state.current.signingIn;
  }

  /** Send what is pending and, with `pull`, fetch the rest. Never rejects: see `status`. */
  async sync({ pull = true } = {}): Promise<void> {
    if (!this.enabled) return;
    this.stopTimer();
    this.wanted = true;
    this.wantsPull ||= pull;
    this.running ??= this.lock(() => this.run()).finally(() => { this.running = null; });
    await this.running;
    // Asked for after the loop had finished but before the lock was released.
    if (this.wanted) await this.sync({ pull: false });
  }

  /** Another tab changed storage: continue from what it wrote. */
  reload(): void {
    const stateChanged = this.state.reload();
    const dataChanged = this.local.reload();
    if (!stateChanged && !dataChanged) return;
    this.epoch++;
    if (dataChanged) this.emitExternal();
    this.emitStatus();
  }

  private async run(): Promise<void> {
    this.setPhase('syncing');
    do {
      const pull = this.wantsPull;
      this.wanted = false;
      this.wantsPull = false;
      try {
        this.reload();
        if (!this.enabled) break;
        await this.pass(pull);
      } catch (err) {
        if (!(err instanceof Superseded)) return this.fail(err);
        this.wanted = true;
        this.wantsPull ||= pull;
      }
    } while (this.wanted);
    this.retryMs = FIRST_RETRY_MS;
    this.setPhase('idle');
  }

  private async pass(pull: boolean): Promise<void> {
    // The cookie decides which account receives the data, and it can change
    // without us knowing (Google login, another tab), so check it every time.
    const { id, email } = await this.request(this.api.me());
    const sameAccount = this.state.current.account?.id === id;
    if (sameAccount) this.state.update({ account: { id, email }, session: 'active', signingIn: false });
    else await this.takeOver({ id, email });
    await this.push();
    if (pull || !sameAccount) await this.pull();
    this.state.update({ lastSyncedAt: new Date().toISOString() });
  }

  /** The device passes to another account: from nobody (first login) or from someone else. */
  private async takeOver(account: Account): Promise<void> {
    const remote = await this.request(this.api.load());
    const previous = this.state.current;
    if (previous.account && hasUnsent(previous)) {
      this.parked.put(previous.account.id, { state: previous, snapshot: this.local.current });
    }
    const parked = this.parked.get(account.id);
    let next = {
      state: { ...(parked?.state ?? initialState()), account, session: 'active' as const, signingIn: false } as SyncState,
      snapshot: parked?.snapshot ?? fromRemote(remote),
    };
    if (!previous.account) next = addAnonymous(next.state, next.snapshot, this.local.current);
    // State first: if the app dies in between, the next pass sees the right owner.
    this.state.update(next.state);
    this.apply(next.snapshot);
    this.parked.remove(account.id);
  }

  private async push(): Promise<void> {
    if (this.state.current.replace === 'clear') {
      await this.request(this.api.clear());
      this.state.update({ replace: null });
    } else if (this.state.current.replace === 'import') {
      await this.pushReplacement();
    }
    for (let batch = this.unsent(MAX_ROUNDS_PER_POST); batch.length; batch = this.unsent(MAX_ROUNDS_PER_POST)) {
      await this.request(this.api.appendRounds(batch.map(roundToSend)));
      this.confirmRounds(batch);
    }
    // `while`, because it may change again while the request is travelling.
    while (this.state.current.profile) {
      const sent = this.local.current.profile;
      const kept = await this.request(this.api.saveProfile(profileToSend(sent)));
      if (this.local.current.profile !== sent) continue;
      this.state.update({ profile: false });
      this.apply({ ...this.local.current, profile: kept });
    }
    while (this.state.current.settings) {
      const sent = this.local.current.settings;
      const kept = await this.request(this.api.saveSettings(settingsToSend(sent)));
      if (this.local.current.settings !== sent) continue;
      this.state.update({ settings: false });
      this.apply({ ...this.local.current, settings: kept });
    }
  }

  /** Whatever is on the device now, rounds played since the import included. The excess goes through the queue. */
  private async pushReplacement(): Promise<void> {
    const { schemaVersion, profile, settings } = this.local.current;
    const rounds = this.unsent(MAX_ROUNDS_PER_REPLACE);
    await this.request(this.api.replace({
      schemaVersion, profile: profileToSend(profile), settings: settingsToSend(settings), rounds: rounds.map(roundToSend),
    }));
    this.confirmRounds(rounds);
    this.state.update({
      replace: null,
      profile: this.local.current.profile !== profile,
      settings: this.local.current.settings !== settings,
    });
  }

  private async pull(): Promise<void> {
    const remote = await this.request(this.api.load());
    this.apply(pull(this.local.current, this.state.current, remote));
  }

  /** Await an answer and drop it if the progress was replaced meanwhile. */
  private async request<T>(answer: Promise<T>): Promise<T> {
    const epoch = this.epoch;
    const result = await answer;
    if (epoch !== this.epoch) throw new Superseded();
    return result;
  }

  private unsent(limit: number): Round[] {
    const ids = new Set(this.state.current.rounds);
    return this.local.current.rounds.filter((r) => ids.has(r.id) && isSendable(r)).slice(0, limit);
  }

  private confirmRounds(sent: readonly Round[]): void {
    const ids = new Set(sent.map((r) => r.id));
    this.state.update({ rounds: this.state.current.rounds.filter((id) => !ids.has(id)) });
    this.emitStatus();
  }

  private countPending(): number {
    const { account, replace, profile, settings } = this.state.current;
    if (!account) return 0;
    return this.unsent(Infinity).length + Number(replace !== null) + Number(profile) + Number(settings);
  }

  private fail(err: unknown): void {
    this.wanted = false;
    this.wantsPull = false;
    if (err instanceof ApiError && err.status === 401) {
      const { session } = this.state.current;
      this.state.update({ session: session === 'active' ? 'expired' : session, signingIn: false });
      return this.setPhase('idle');
    }
    const offline = err instanceof ApiError && err.status === 0;
    if (!offline) console.warn('Sync failed', err);
    this.schedule(this.retryMs, true);
    this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
    this.setPhase(offline ? 'offline' : 'error');
  }

  private schedule(ms: number, pull: boolean): void {
    this.stopTimer();
    this.wantsPull ||= pull;
    this.timer = setTimeout(() => void this.sync({ pull: false }), ms);
  }

  private stopTimer(): void {
    clearTimeout(this.timer);
  }

  /** Store a result of the sync, and tell the app only if something it shows changed. */
  private apply(next: ProgressSnapshot): void {
    const now = this.local.current;
    const same = equal(now.profile, next.profile) && equal(now.settings, next.settings)
      && now.rounds.length === next.rounds.length && now.rounds.every((r, i) => r.id === next.rounds[i]!.id);
    if (same) return;
    void this.local.replace(next);
    this.emitExternal();
  }

  private emitExternal(): void {
    // A copy of the list: the app appends to its own.
    this.onExternal({ ...this.local.current, rounds: [...this.local.current.rounds] });
  }

  private setPhase(phase: SyncStatus['phase']): void {
    this.phase = phase;
    this.emitStatus();
  }

  private emitStatus(): void {
    this.statusListeners.forEach((l) => l());
  }
}

/** Lock within this tab only. */
function oneAtATime(): Lock {
  let last: Promise<unknown> = Promise.resolve();
  return (task) => {
    const result = last.then(task);
    last = result.catch(() => {});
    return result;
  };
}
