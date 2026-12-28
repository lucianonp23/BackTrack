import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../src/data/api';
import { LocalStorageRepository, STORAGE_KEY } from '../src/data/localStorageRepository';
import { SyncedRepository } from '../src/data/syncedRepository';
import type { RoundScore } from '../src/domain/types';
import { AccountStore } from '../src/state/account';
import { AppStore } from '../src/state/appStore';
import { FakeApi, FakeBrowser } from './fakeApi';
import { MemoryStorage } from './helpers';

const ANA = 'ana@example.com';
const RUI = 'rui@example.com';
const PASSWORD = 'a long password';

const score = (v: number, a = v): RoundScore => ({
  visual: { hits: 0, misses: 0, falseAlarms: 0, percent: v },
  audio: { hits: 0, misses: 0, falseAlarms: 0, percent: a },
});

let api: FakeApi;
beforeEach(() => {
  // Real timers would let the background sync fire at arbitrary points; tests call sync() themselves.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  api = new FakeApi();
  api.addUser(ANA);
  api.addUser(RUI);
});
afterEach(() => vi.useRealTimers());

/** One device: storage and cookies survive `reopen()`, memory doesn't. */
class Device {
  readonly storage = new MemoryStorage();
  readonly browser = new FakeBrowser(api);
  repo!: SyncedRepository;
  store!: AppStore;
  account!: AccountStore;

  static async open(): Promise<Device> {
    const d = new Device();
    await d.reopen();
    return d;
  }

  async reopen(): Promise<void> {
    const client = new ApiClient(api.url, this.browser.fetch);
    this.repo = new SyncedRepository(new LocalStorageRepository(this.storage), client, { storage: this.storage });
    this.store = await AppStore.open(this.repo);
    this.account = new AccountStore(client, this.repo);
  }

  login(email = ANA) { return this.account.login(email, PASSWORD); }
  sync() { return this.repo.sync(); }
  play(v = 80) {
    vi.setSystemTime(Date.now() + 1000);
    return this.store.recordRound({ level: this.store.profile.level, score: score(v), speed: 1, scientific: true, letterMode: 'speak' });
  }
  get ids() { return this.store.rounds.map((r) => r.id); }
}

async function signedInPair(): Promise<[Device, Device]> {
  const a = await Device.open();
  const b = await Device.open();
  await a.login();
  await b.login();
  return [a, b];
}

describe('local first', () => {
  it('makes no request at all without an account', async () => {
    const d = await Device.open();
    await d.play();
    await d.store.updateSettings({ showGrid: false });
    await d.sync();
    await vi.runAllTimersAsync();
    expect(d.browser.requests).toEqual([]);
  });

  it('records a round offline without waiting, and uploads it later', async () => {
    const [a, b] = await signedInPair();
    a.browser.online = false;
    const round = await a.play();
    await a.sync();
    expect(a.ids).toEqual([round.id]);
    expect(a.account.status).toMatchObject({ phase: 'offline', pending: 2 }); // the round and the level

    await a.reopen(); // the queue survives closing the app
    a.browser.online = true;
    await a.sync();
    expect(a.account.status).toMatchObject({ phase: 'idle', pending: 0 });
    await b.sync();
    expect(b.ids).toEqual([round.id]);
  });

  it('syncs by itself shortly after a change', async () => {
    const a = await Device.open();
    await a.login();
    const round = await a.play();
    expect(api.roundIds(ANA)).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.roundIds(ANA)).toEqual([round.id]);
  });

  it('retries by itself while the API is down', async () => {
    const a = await Device.open();
    await a.login();
    a.browser.online = false;
    await a.play();
    await a.sync();
    a.browser.online = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.roundIds(ANA)).toHaveLength(1);
  });

  it('tells the running app about changes from another device', async () => {
    const [a, b] = await signedInPair();
    const listener = vi.fn();
    b.store.subscribe(listener);
    await b.sync();
    expect(listener).not.toHaveBeenCalled(); // nothing new, nothing to redraw
    await a.play(95);
    await a.store.updateSettings({ theme: 'dark' });
    await a.sync();
    await b.sync();
    expect(listener).toHaveBeenCalledWith(true);
    expect(b.store.profile.level).toBe(2);
    expect(b.store.settings.theme).toBe('dark');
  });
});

describe('default values', () => {
  it('a new device takes the account values instead of uploading its defaults', async () => {
    const a = await Device.open();
    await a.login();
    await a.play(95);
    await a.store.updateSettings({ theme: 'dark', haptics: false });
    await a.sync();

    vi.setSystemTime(Date.now() + 60_000); // the defaults on the new device are newer
    const b = await Device.open();
    await b.login();
    expect(b.browser.writes).toEqual([]);
    expect(b.store.settings).toMatchObject({ theme: 'dark', haptics: false });
    expect(b.store.profile.level).toBe(2);
  });

  it('a new device sends nothing to a new account', async () => {
    const a = await Device.open();
    await a.login();
    expect(a.browser.writes).toEqual([]);
    expect(api.of(ANA)).toMatchObject({ profile: null, settings: null });
  });

  it('keeps a change made with a slow clock', async () => {
    const [a, b] = await signedInPair();
    await a.store.updateSettings({ theme: 'dark' });
    await a.sync();
    await b.sync();
    vi.setSystemTime(Date.now() - 3600_000);
    await b.store.updateSettings({ theme: 'light' });
    await b.sync();
    expect(b.store.settings.theme).toBe('light');
    expect(api.of(ANA).settings!.theme).toBe('light');
  });
});

describe('reset and import', () => {
  it('confirmed rounds do not come back after a reset on another device', async () => {
    const [a, b] = await signedInPair();
    await a.play(95);
    await a.store.updateSettings({ theme: 'dark' });
    await a.sync();
    await b.sync();
    expect(b.ids).toHaveLength(1);
    expect(b.store.profile.level).toBe(2);

    await a.store.reset();
    await a.sync();
    b.browser.requests.length = 0;
    await b.sync();
    expect(b.ids).toEqual([]);
    expect(b.store.profile.level).toBe(1);
    expect(b.store.settings.theme).toBe('system');
    expect(b.browser.writes).toEqual([]);
    expect(api.roundIds(ANA)).toEqual([]);
  });

  it('a round not yet uploaded survives a reset on another device', async () => {
    const [a, b] = await signedInPair();
    await b.play();
    await b.sync();
    b.browser.online = false;
    const offline = await b.play();
    await a.store.reset();
    await a.sync();
    b.browser.online = true;
    await b.sync();
    expect(b.ids).toEqual([offline.id]);
    expect(api.roundIds(ANA)).toEqual([offline.id]);
  });

  it('an offline reset reaches the server before the rounds played after it', async () => {
    const a = await Device.open();
    await a.login();
    await a.play();
    await a.sync();
    a.browser.online = false;
    await a.play();
    await a.store.reset();
    const after = await a.play();
    await a.sync();
    await a.reopen();
    a.browser.online = true;
    a.browser.requests.length = 0;
    await a.sync();
    expect(a.browser.writes[0]).toBe('DELETE /backtrack/progress');
    expect(api.roundIds(ANA)).toEqual([after.id]);
    expect(a.ids).toEqual([after.id]);
  });

  it('an offline import replaces the account, including rounds played after it', async () => {
    const other = await Device.open();
    const imported = await other.play(95);
    const file = JSON.parse(JSON.stringify(other.store.exportData()));

    const a = await Device.open();
    await a.login();
    await a.play();
    await a.sync();
    a.browser.online = false;
    await a.play();
    await a.store.importData(file);
    const after = await a.play();
    await a.sync();
    await a.reopen();
    a.browser.online = true;
    await a.sync();
    expect(api.roundIds(ANA).sort()).toEqual([imported.id, after.id].sort());
    expect(a.ids).toEqual([imported.id, after.id]);
    expect(a.account.status.pending).toBe(0);
  });

  it.each([
    ['import then reset', true, 0],
    ['reset then import', false, 1],
  ])('the last one wins offline: %s', async (_, resetLast, expected) => {
    const other = await Device.open();
    await other.play();
    const file = JSON.parse(JSON.stringify(other.store.exportData()));
    const a = await Device.open();
    await a.login();
    await a.play();
    await a.play();
    await a.sync();
    a.browser.online = false;
    if (!resetLast) await a.store.reset();
    await a.store.importData(file);
    if (resetLast) await a.store.reset();
    a.browser.online = true;
    await a.sync();
    expect(api.roundIds(ANA)).toHaveLength(expected);
    expect(a.ids).toHaveLength(expected);
  });

  it('uploads an import above the 5000-round limit in full', async () => {
    const a = await Device.open();
    await a.login();
    const one = await a.play();
    const file = a.store.exportData();
    file.rounds = Array.from({ length: 5600 }, (_, i) => ({ ...one, id: `r${i}`, createdAt: new Date(1.7e12 + i * 1000).toISOString() }));
    await a.store.importData(file);
    await a.sync();
    expect(a.browser.writes).toContain('PUT /backtrack/progress');
    expect(api.roundIds(ANA)).toHaveLength(5600);
    expect(a.ids).toHaveLength(5600);
  });

  it('keeps rounds the server would refuse on the device, without blocking the others', async () => {
    const a = await Device.open();
    await a.login();
    const one = await a.play();
    const file = a.store.exportData();
    file.rounds = [{ ...one, id: 'bad', day: 'yesterday' }, { ...one, id: 'good' }];
    await a.store.importData(file);
    await a.sync();
    await a.sync();
    expect(api.roundIds(ANA)).toEqual(['good']);
    expect(a.ids.sort()).toEqual(['bad', 'good']);
    expect(a.account.status).toMatchObject({ phase: 'idle', pending: 0 });
  });
});

describe('accounts on one device', () => {
  it('first login adds the anonymous progress to the account', async () => {
    const a = await Device.open();
    await a.login();
    await a.play(95);
    await a.play(95); // level 3
    await a.sync();

    const b = await Device.open();
    const anonymous = await b.play(95); // level 2, newer than the account's
    await b.store.updateSettings({ swapButtons: true });
    await b.login();
    expect(b.ids).toHaveLength(3);
    expect(b.ids).toContain(anonymous.id);
    expect(b.store.profile.level).toBe(3); // one anonymous round must not undo the account's level
    expect(api.roundIds(ANA)).toHaveLength(3);
    expect(api.of(ANA).settings!.swapButtons).toBe(true);
    await a.sync();
    expect(a.ids).toEqual(b.ids);
  });

  it('another account never sees or receives the previous one', async () => {
    const d = await Device.open();
    await d.login(ANA);
    await d.play(95);
    await d.store.updateSettings({ theme: 'dark' });
    await d.sync();
    await d.account.signOut();
    await d.login(RUI);
    expect(d.ids).toEqual([]);
    expect(d.store.profile.level).toBe(1);
    expect(d.store.settings.theme).toBe('system');
    expect(api.of(RUI)).toMatchObject({ profile: null, settings: null });
    expect(api.roundIds(RUI)).toEqual([]);
  });

  it('keeps what the previous account had not uploaded until it signs in again', async () => {
    const d = await Device.open();
    await d.login(ANA);
    d.browser.online = false;
    const unsent = await d.play(95);
    d.browser.online = true;
    await d.account.signOut();
    await d.login(RUI);
    const rui = await d.play();
    await d.sync();
    expect(d.ids).toEqual([rui.id]);
    await d.reopen();
    await d.account.signOut();
    await d.login(ANA);
    expect(d.ids).toEqual([unsent.id]);
    expect(d.store.profile.level).toBe(2);
    expect(api.roundIds(ANA)).toEqual([unsent.id]);
    expect(api.roundIds(RUI)).toEqual([rui.id]);
  });

  it('notices when the browser session belongs to someone else (Google, another tab)', async () => {
    const d = await Device.open();
    await d.login(ANA);
    await d.play();
    // The cookie changes without this tab knowing.
    await d.browser.fetch(`${api.url}/auth/login`, { method: 'POST', body: JSON.stringify({ email: RUI, password: PASSWORD }) });
    await d.sync();
    expect(api.roundIds(RUI)).toEqual([]);
    expect(d.account.status.email).toBe(RUI);
    expect(d.ids).toEqual([]);
  });

  it('erasing after signing out only affects the device', async () => {
    const d = await Device.open();
    await d.login();
    const round = await d.play();
    await d.sync();
    await d.account.signOut();
    await d.store.reset();
    expect(d.account.status.email).toBeNull();
    await d.login();
    expect(api.roundIds(ANA)).toEqual([round.id]);
    expect(d.ids).toEqual([round.id]);
  });

  it('signing out keeps progress here, stops requests, and needs the server', async () => {
    const d = await Device.open();
    await d.login();
    await d.play();
    d.browser.online = false;
    await expect(d.account.signOut()).rejects.toThrow();
    expect(d.account.status.session).toBe('active'); // the cookie is still valid, so don't pretend
    d.browser.online = true;
    await d.account.signOut();
    d.browser.requests.length = 0;
    const later = await d.play();
    await d.sync();
    await vi.runAllTimersAsync();
    expect(d.browser.requests).toEqual([]);
    expect(d.ids).toHaveLength(2);
    await d.login();
    expect(api.roundIds(ANA)).toContain(later.id);
  });

  it('deleting the account names the apps and leaves the device anonymous with its progress', async () => {
    const d = await Device.open();
    await d.login();
    await d.play();
    await d.sync();
    const scope = await d.account.deletionScope();
    expect(scope).toMatchObject({ email: ANA, apps: ['BackTrack', 'NeuroPulse'] });
    await d.account.deleteAccount(scope.id);
    expect(api.users.has(ANA)).toBe(false);
    expect(d.account.status).toMatchObject({ email: null, session: 'none' });
    expect(d.ids).toHaveLength(1);
    d.browser.requests.length = 0;
    await d.sync();
    expect(d.browser.requests).toEqual([]);
  });
});

it('only deletes the account that was confirmed, even if another tab signed in as someone else', async () => {
  const d = await Device.open();
  await d.login(ANA);
  const { id } = await d.account.deletionScope();
  await d.browser.fetch(`${api.url}/auth/login`, { method: 'POST', body: JSON.stringify({ email: RUI, password: PASSWORD }) });
  await expect(d.account.deleteAccount(id)).rejects.toThrow();
  expect([...api.users.keys()]).toEqual([ANA, RUI]);
});

describe('expired session', () => {
  it('keeps playing and the queue, asks for login, and resumes after it', async () => {
    const d = await Device.open();
    await d.login();
    const first = await d.play();
    // Expires halfway: the identity check passes, the upload doesn't.
    d.browser.onRequest = (req) => { if (req.method === 'POST') api.sessions.clear(); };
    await d.sync();
    d.browser.onRequest = null;
    expect(d.account.status).toMatchObject({ session: 'expired', email: ANA, pending: 2 });

    const second = await d.play();
    await d.reopen();
    expect(d.account.status.session).toBe('expired');
    d.browser.requests.length = 0;
    await d.sync();
    expect(d.browser.requests).toEqual([]); // no point asking until the next login
    await d.login();
    expect(d.account.status).toMatchObject({ session: 'active', pending: 0 });
    expect(api.roundIds(ANA)).toEqual([first.id, second.id]);
    expect(d.ids).toEqual([first.id, second.id]);
  });

  it('a wrong password is not an expired session', async () => {
    const d = await Device.open();
    await expect(d.account.login(ANA, 'nope nope nope')).rejects.toMatchObject({ status: 401 });
    expect(d.account.status).toMatchObject({ session: 'none', email: null });
  });

  it('an abandoned Google login leaves things as they were', async () => {
    const d = await Device.open();
    d.repo.expectSignIn();
    await d.reopen();
    await d.sync();
    expect(d.account.status).toMatchObject({ session: 'none', email: null, phase: 'idle' });
    d.browser.requests.length = 0;
    await d.sync();
    expect(d.browser.requests).toEqual([]);
  });

  it('finishes a login whose first sync failed when the app opens again', async () => {
    const d = await Device.open();
    d.browser.onRequest = (req) => { if (req.path === '/auth/me') throw new TypeError('Failed to fetch'); };
    await d.login();
    d.browser.onRequest = null;
    await d.reopen();
    await d.sync();
    expect(d.account.status).toMatchObject({ session: 'active', email: ANA });
  });
});

describe('upload queue', () => {
  it('sends more than 500 rounds in batches', async () => {
    const d = await Device.open();
    const one = await d.play();
    const file = d.store.exportData();
    file.rounds = Array.from({ length: 1201 }, (_, i) => ({ ...one, id: `r${i}`, createdAt: new Date(1.7e12 + i * 1000).toISOString() }));
    await d.store.importData(file);
    await d.login();
    const batches = d.browser.requests.filter((r) => r.path.endsWith('/rounds')).map((r) => r.body.rounds.length);
    expect(batches).toEqual([500, 500, 201]);
    expect(api.roundIds(ANA)).toHaveLength(1201);
  });

  it('resends a batch whose answer was lost without duplicating it', async () => {
    const d = await Device.open();
    await d.login();
    const round = await d.play();
    d.browser.onResponse = (req) => { if (req.method === 'POST') throw new TypeError('Failed to fetch'); };
    await d.sync();
    expect(d.account.status.pending).toBe(2);
    d.browser.onResponse = null;
    await d.sync();
    expect(api.roundIds(ANA)).toEqual([round.id]);
    expect(d.ids).toEqual([round.id]);
  });

  it.each(['POST /backtrack/progress/rounds', 'PUT /backtrack/progress/profile', 'GET /backtrack/progress', 'GET /auth/me'])(
    'keeps changes made during %s', async (moment) => {
      const d = await Device.open();
      await d.login();
      await d.play(95);
      let during: string | null = null;
      d.browser.onResponse = async (req) => {
        if (during || `${req.method} ${req.path}` !== moment) return;
        during = 'claimed';
        during = (await d.play(95)).id;
        await d.store.updateSettings({ theme: 'dark' });
      };
      await d.sync();
      await d.sync();
      expect(d.ids).toHaveLength(2);
      expect(d.store.profile.level).toBe(3);
      expect(d.store.settings.theme).toBe('dark');
      expect(api.roundIds(ANA)).toContain(during);
      expect(api.of(ANA).profile!.level).toBe(3);
      expect(api.of(ANA).settings!.theme).toBe('dark');
    });

  it('keeps a setting changed while the previous one was being sent', async () => {
    const d = await Device.open();
    await d.login();
    await d.store.updateSettings({ theme: 'dark' });
    let done = false;
    d.browser.onResponse = async (req) => {
      if (done || req.path !== '/backtrack/progress/settings') return;
      done = true;
      await d.store.updateSettings({ theme: 'light' });
    };
    await d.sync();
    expect(d.store.settings.theme).toBe('light');
    expect(api.of(ANA).settings!.theme).toBe('light');
  });

  it.each(['POST /backtrack/progress/rounds', 'GET /backtrack/progress', 'PUT /backtrack/progress/profile'])(
    'a reset during %s wins over the answer', async (moment) => {
      const d = await Device.open();
      await d.login();
      await d.play(95);
      let done = false;
      d.browser.onResponse = async (req) => {
        if (done || `${req.method} ${req.path}` !== moment) return;
        done = true;
        await d.store.reset();
      };
      await d.sync();
      expect(done).toBe(true);
      expect(d.ids).toEqual([]);
      expect(d.store.profile.level).toBe(1);
      expect(api.roundIds(ANA)).toEqual([]);
      expect(api.of(ANA).profile).toBeNull();
    });

  it('an import during an upload is sent whole', async () => {
    const d = await Device.open();
    await d.login();
    const round = await d.play();
    const file = JSON.parse(JSON.stringify(d.store.exportData()));
    let done = false;
    d.browser.onResponse = async (req) => {
      if (done || req.method !== 'POST') return;
      done = true;
      await d.store.importData(file); // same ids as the batch being confirmed
    };
    await d.sync();
    expect(d.browser.writes).toContain('PUT /backtrack/progress');
    expect(api.roundIds(ANA)).toEqual([round.id]);
    expect(d.account.status.pending).toBe(0);
  });
});

describe('two tabs', () => {
  it('a tab picks up what another tab wrote', async () => {
    const d = await Device.open();
    await d.login();
    const client = new ApiClient(api.url, d.browser.fetch);
    const otherRepo = new SyncedRepository(new LocalStorageRepository(d.storage), client, { storage: d.storage });
    const otherStore = await AppStore.open(otherRepo);
    const round = await d.play();
    otherRepo.reload(); // what the `storage` event triggers
    expect(otherStore.rounds.map((r) => r.id)).toEqual([round.id]);
    const second = await otherStore.recordRound({ level: 1, score: score(80), speed: 1, scientific: true, letterMode: 'speak' });
    await d.sync(); // notices the other tab's write even without the event
    expect(d.ids).toEqual([round.id, second.id]);
    expect(api.roundIds(ANA)).toEqual([round.id, second.id]);
  });

  it('does not throw away progress that only fits in memory', async () => {
    const d = await Device.open();
    await d.login();
    d.storage.setItem = () => { throw new Error('QuotaExceededError'); };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const round = await d.play();
    await d.sync();
    expect(d.ids).toEqual([round.id]);
    expect(api.roundIds(ANA)).toEqual([round.id]);
    warn.mockRestore();
  });
});

it('without sync, stored data keeps its format', async () => {
  const storage = new MemoryStorage();
  const store = await AppStore.open(new LocalStorageRepository(storage));
  await store.setLevel(2);
  expect([...storage.data.keys()]).toEqual([STORAGE_KEY]);
});
