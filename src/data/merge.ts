// How progress from two places becomes one. Pure functions.

import type { MathLevels } from '../domain/math/types';
import { MATH_OPS } from '../domain/math/types';
import type { Profile, ProgressSnapshot, Round, Settings } from '../domain/types';
import type { RemoteProgress } from './api';
import { emptySnapshot } from './schema';
import type { SyncState } from './syncState';

/** Structural equality for the plain JSON values we store, whatever the key order. */
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => equal(x[k], y[k]));
}

/** `updatedAt` is the moment the defaults were created, so it says nothing about a choice. */
const isDefault = <T extends { updatedAt: string }>(value: T, defaults: T): boolean =>
  equal({ ...value, updatedAt: '' }, { ...defaults, updatedAt: '' });

const time = (r: Round): number => Date.parse(r.createdAt) || 0;
const byTime = (a: Round, b: Round): number => time(a) - time(b);

/** Snapshot of an account as the server has it, with defaults for what was never sent. */
export function fromRemote(remote: RemoteProgress): ProgressSnapshot {
  const empty = emptySnapshot();
  return { ...empty, profile: remote.profile ?? empty.profile, settings: remote.settings ?? empty.settings, rounds: remote.rounds };
}

/**
 * Bring the device in line with the server, keeping only what still has to be
 * sent. Everything else the server doesn't have was erased on another device.
 */
export function pull(local: ProgressSnapshot, state: SyncState, remote: RemoteProgress): ProgressSnapshot {
  const empty = emptySnapshot();
  const mine = new Map(local.rounds.map((r) => [r.id, r]));
  const theirs = new Set(remote.rounds.map((r) => r.id));
  const pending = new Set(state.rounds);
  return {
    ...local,
    profile: state.profile ? local.profile : remote.profile ?? (isDefault(local.profile, empty.profile) ? local.profile : empty.profile),
    settings: state.settings ? local.settings : remote.settings ?? (isDefault(local.settings, empty.settings) ? local.settings : empty.settings),
    rounds: [
      ...remote.rounds.map((r) => mine.get(r.id) ?? r),
      ...local.rounds.filter((r) => pending.has(r.id) && !theirs.has(r.id)),
    ].sort(byTime),
  };
}

const later = (a: string, b: string): string => (a > b ? a : b);

/**
 * The account's profile stays the reference, and levels keep the highest of the
 * two: most recent wins would let one round on a new phone undo months of levels.
 */
function mergeProfile(account: Profile, anonymous: Profile): Profile {
  const mathLevels = Object.fromEntries(
    MATH_OPS.map((op) => [op, Math.max(account.mathLevels[op], anonymous.mathLevels[op])]),
  ) as MathLevels;
  return {
    level: Math.max(account.level, anonymous.level),
    challengeStart: account.challengeStart ?? anonymous.challengeStart,
    tutorialSeen: account.tutorialSeen || anonymous.tutorialSeen,
    mathLevels,
    updatedAt: account.updatedAt,
  };
}

/** First login on a device already in use: add its progress to the account's. */
export function addAnonymous(
  state: SyncState, account: ProgressSnapshot, anonymous: ProgressSnapshot,
): { state: SyncState; snapshot: ProgressSnapshot } {
  const empty = emptySnapshot();
  const known = new Set(account.rounds.map((r) => r.id));
  const added = anonymous.rounds.filter((r) => !known.has(r.id));

  const merged = mergeProfile(account.profile, anonymous.profile);
  const profileChanged = !equal(merged, account.profile);
  const settingsChanged = !isDefault(anonymous.settings, empty.settings)
    && (isDefault(account.settings, empty.settings) || anonymous.settings.updatedAt > account.settings.updatedAt);

  return {
    state: {
      ...state,
      rounds: [...state.rounds, ...added.map((r) => r.id)],
      profile: state.profile || profileChanged,
      settings: state.settings || settingsChanged,
    },
    snapshot: {
      ...account,
      profile: profileChanged
        // Newer than both, or the server would keep its own.
        ? { ...merged, updatedAt: later(new Date().toISOString(), after(account.profile.updatedAt)) }
        : account.profile,
      settings: settingsChanged ? anonymous.settings : account.settings,
      rounds: [...account.rounds, ...added].sort(byTime),
    },
  };
}

/** The next instant after an ISO timestamp. */
const after = (iso: string): string => new Date((Date.parse(iso) || 0) + 1).toISOString();
