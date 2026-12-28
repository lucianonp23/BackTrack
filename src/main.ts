// Composition root: builds the services and wires the views together.
// The repository chosen here decides where progress is stored.

import './styles.css';
import { registerSW } from 'virtual:pwa-register';
import { ApiClient } from './data/api';
import { LocalStorageRepository, safeLocalStorage } from './data/localStorageRepository';
import { SyncedRepository } from './data/syncedRepository';
import { crossTabLock, watchConnection } from './services/connection';
import { Speech } from './services/speech';
import { applyTheme } from './services/theme';
import { AccountStore, readAuthHash } from './state/account';
import { AppStore, effectiveSettings } from './state/appStore';
import type { AppContext } from './ui/context';
import { mountDebugPanel } from './ui/debug';
import { Router } from './ui/router';
import { setupAccount } from './ui/views/account';
import { setupHome } from './ui/views/home';
import { setupMath } from './ui/views/math/math';
import { PlayView, type RoundResult } from './ui/views/play';
import { setupResult } from './ui/views/result';
import { setupSettings } from './ui/views/settings';
import { setupStats } from './ui/views/stats';

/** Account and sync, only in builds that know the API's address. */
function createSync(apiUrl: string): { repo: SyncedRepository; account: AccountStore } {
  const api = new ApiClient(apiUrl);
  const lock = crossTabLock('backtrack-sync');
  const repo = new SyncedRepository(new LocalStorageRepository(), api, { storage: safeLocalStorage(), ...(lock && { lock }) });
  return { repo, account: new AccountStore(api, repo) };
}

/** Read what a login left in the address and remove it at once: the token must not stay in the history. */
function takeAuthHash(): ReturnType<typeof readAuthHash> {
  const found = readAuthHash(location.hash);
  if (found) history.replaceState(null, '', location.pathname + location.search);
  return found;
}

async function main(): Promise<void> {
  const sync = import.meta.env.VITE_API_URL ? createSync(import.meta.env.VITE_API_URL) : null;
  const authHash = sync && takeAuthHash();
  const store = await AppStore.open(sync?.repo ?? new LocalStorageRepository());
  const speech = new Speech();
  const router = new Router();
  speech.setVoice(store.settings.voiceLang, store.settings.voiceURI);
  applyTheme(store.settings.theme);
  store.subscribe((external) => {
    applyTheme(store.settings.theme);
    if (!external) return;
    speech.setVoice(store.settings.voiceLang, store.settings.voiceURI);
    router.refresh();
  });

  const play = new PlayView(speech, router, (result) => void onRoundFinished(result));

  const ctx: AppContext = {
    store, speech, router, account: sync?.account ?? null,
    startRound: ({ practice = false } = {}) =>
      play.start(store.profile.level, effectiveSettings(store.settings), { practice }),
  };

  const result = setupResult(ctx);
  setupHome(ctx);
  setupStats(ctx);
  setupSettings(ctx);
  setupMath(ctx);
  mountDebugPanel(speech);

  async function onRoundFinished(r: RoundResult): Promise<void> {
    const levelBefore = store.profile.level;
    if (r.practice) await store.markTutorialSeen();
    else await store.recordRound({ level: r.level, score: r.score, speed: r.speed, scientific: r.scientific, letterMode: r.letterMode });
    result.show(r, levelBefore);
  }

  router.show('home');
  if (sync) {
    const { handleHash } = setupAccount(ctx, sync.account);
    if (authHash) handleHash(authHash);
    // The link can also be opened in a tab where the app is already running.
    window.addEventListener('hashchange', () => {
      const hash = takeAuthHash();
      if (hash) handleHash(hash);
    });
    watchConnection({ onWake: () => void sync.account.sync(), onOtherTab: () => sync.repo.reload() });
    void sync.account.sync();
  }
  registerSW({ immediate: true });
}

void main();
