import type { Speech } from '../services/speech';
import type { AccountStore } from '../state/account';
import type { AppStore } from '../state/appStore';
import type { Router } from './router';

/** Shared services handed to every view module by main.ts (the composition root). */
export interface AppContext {
  store: AppStore;
  /** Null when the app is built without an API. */
  account: AccountStore | null;
  speech: Speech;
  router: Router;
  startRound(options?: { practice?: boolean }): void;
}
