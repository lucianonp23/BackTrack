// What a device must remember between launches to sync safely. Kept apart from
// the progress itself, so `backtrack.v2` is the same with or without sync.

import type { ProgressSnapshot } from '../domain/types';
import type { Account } from './api';
import type { KeyValueStore } from './localStorageRepository';
import { parseSnapshot } from './schema';

export const SYNC_KEY = 'backtrack.sync';
export const PARKED_KEY = 'backtrack.parked';

/**
 * - `none`: never signed in, or signed out on purpose
 * - `active`: signed in, as far as this device knows
 * - `expired`: the server no longer accepts the session; needs a new login
 */
export type Session = 'none' | 'active' | 'expired';

export interface SyncState {
  /** Whose progress is on this device. Kept after signing out, so it never ends up in another account. */
  account: Account | null;
  session: Session;
  /** A login may have just happened (Google comes back through a page load): ask the server who we are. */
  signingIn: boolean;
  /**
   * The whole progress was replaced here and the server doesn't know yet. Sent
   * before everything else. Only the last replacement matters: it makes the
   * earlier ones, and the queue they had, irrelevant.
   */
  replace: 'clear' | 'import' | null;
  /**
   * Ids of rounds the server hasn't confirmed. A round on the device that is
   * neither here nor on the server was erased elsewhere, and must not return.
   */
  rounds: string[];
  /** Changed by the person and not confirmed. Defaults never set these. */
  profile: boolean;
  settings: boolean;
  lastSyncedAt: string | null;
}

export const initialState = (): SyncState => ({
  account: null, session: 'none', signingIn: false, replace: null, rounds: [], profile: false, settings: false, lastSyncedAt: null,
});

export const hasUnsent = (s: SyncState): boolean => s.replace !== null || s.rounds.length > 0 || s.profile || s.settings;

function parseState(raw: string | null): SyncState {
  try {
    return { ...initialState(), ...(JSON.parse(raw ?? '{}') as Partial<SyncState>) };
  } catch {
    return initialState();
  }
}

/** The sync state in storage, with a copy in memory. */
export class SyncStateStore {
  private value: SyncState;
  private seen: string | null;

  constructor(private readonly storage: KeyValueStore | null) {
    this.seen = this.raw();
    this.value = parseState(this.seen);
  }

  get current(): Readonly<SyncState> { return this.value; }

  update(patch: Partial<SyncState>): void {
    this.value = { ...this.value, ...patch };
    const raw = JSON.stringify(this.value);
    try {
      this.storage?.setItem(SYNC_KEY, raw);
      this.seen = raw;
    } catch (err) {
      console.warn('Could not persist the sync queue', err);
    }
  }

  /** Take over what another tab wrote. False when there is nothing new. */
  reload(): boolean {
    const raw = this.raw();
    if (raw === null || raw === this.seen) return false;
    this.seen = raw;
    this.value = parseState(raw);
    return true;
  }

  private raw(): string | null {
    try {
      return this.storage?.getItem(SYNC_KEY) ?? null;
    } catch {
      return null;
    }
  }
}

export interface Parked {
  state: SyncState;
  snapshot: ProgressSnapshot;
}

/** Progress of accounts that left this device with changes still to send, until they sign in again. */
export class ParkedProgress {
  constructor(private readonly storage: KeyValueStore | null) {}

  get(accountId: string): Parked | null {
    const found = this.read()[accountId];
    return found ? { state: found.state, snapshot: parseSnapshot(found.snapshot) } : null;
  }

  /** Throws if it can't be stored: the caller is about to overwrite the only other copy. */
  put(accountId: string, parked: Parked): void {
    if (!this.storage) throw new Error('No storage to keep the previous account in');
    this.storage.setItem(PARKED_KEY, JSON.stringify({ ...this.read(), [accountId]: parked }));
  }

  remove(accountId: string): void {
    const { [accountId]: found, ...rest } = this.read();
    if (!found) return;
    if (Object.keys(rest).length) this.storage?.setItem(PARKED_KEY, JSON.stringify(rest));
    else this.clear();
  }

  clear(): void {
    try {
      this.storage?.removeItem(PARKED_KEY);
    } catch { /* storage blocked */ }
  }

  private read(): Record<string, Parked> {
    try {
      return JSON.parse(this.storage?.getItem(PARKED_KEY) ?? '{}') as Record<string, Parked>;
    } catch {
      return {};
    }
  }
}
