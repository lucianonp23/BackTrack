import type { Profile, Round, Settings } from '../src/domain/types';

interface Progress { profile: Profile | null; settings: Settings | null; rounds: Map<string, Round> }
export interface FakeRequest { method: string; path: string; body: any }

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const emptyProgress = (): Progress => ({ profile: null, settings: null, rounds: new Map() });

/**
 * In-memory stand-in for the real API (personal-api-aws, src/auth and src/backtrack):
 * same routes, status codes, size limits, idempotency and last-write-wins rules.
 */
export class FakeApi {
  readonly url = 'https://api.example.test';
  readonly apps = ['BackTrack', 'NeuroPulse'];
  readonly users = new Map<string, { id: string; email: string; password: string }>();
  readonly progress = new Map<string, Progress>();
  readonly sessions = new Map<string, string>();
  private nextId = 1;

  addUser(email: string, password = 'a long password'): string {
    const id = `user-${this.nextId++}`;
    this.users.set(email, { id, email, password });
    this.progress.set(id, emptyProgress());
    return id;
  }

  of(email: string): Progress {
    return this.progress.get(this.users.get(email)!.id)!;
  }

  roundIds(email: string): string[] {
    return [...this.of(email).rounds.keys()];
  }

  handle(req: FakeRequest, browser: FakeBrowser): Response {
    const { method, path, body } = req;
    const empty = (status: number) => new Response(null, { status });
    const json = (value: unknown, status = 200) => Response.json(value, { status });

    if (path === '/auth/email-link') return json({ message: 'ok' }, 202);
    if (path === '/auth/login') {
      const user = this.users.get(body.email);
      if (!user || user.password !== body.password) return json({ message: 'E-mail ou senha incorretos' }, 401);
      browser.cookie = `session-${this.nextId++}`;
      this.sessions.set(browser.cookie, user.id);
      return empty(204);
    }
    if (path === '/auth/logout') {
      if (browser.cookie) this.sessions.delete(browser.cookie);
      browser.cookie = null;
      return empty(204);
    }

    const userId = browser.cookie ? this.sessions.get(browser.cookie) : undefined;
    const user = [...this.users.values()].find((u) => u.id === userId);
    if (!user) return json({ message: 'Sessão em falta ou expirada' }, 401);
    const mine = this.progress.get(user.id)!;

    switch (`${method} ${path}`) {
      case 'GET /auth/me': return json({ id: user.id, email: user.email, apps: this.apps });
      case 'DELETE /auth/me':
        this.users.delete(user.email);
        this.progress.delete(user.id);
        browser.cookie = null;
        return empty(204);
      case 'GET /backtrack/progress': return json({
        schemaVersion: 2, profile: mine.profile, settings: mine.settings,
        rounds: [...mine.rounds.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      });
      case 'POST /backtrack/progress/rounds':
        if (!validRounds(body.rounds, 500) || body.rounds.length === 0) return json({ message: 'Dados inválidos' }, 400);
        for (const r of body.rounds) if (!mine.rounds.has(r.id)) mine.rounds.set(r.id, r);
        return empty(204);
      case 'PUT /backtrack/progress/profile':
        if (!mine.profile || mine.profile.updatedAt < body.updatedAt) mine.profile = body;
        return json(mine.profile);
      case 'PUT /backtrack/progress/settings':
        if (!mine.settings || mine.settings.updatedAt < body.updatedAt) mine.settings = body;
        return json(mine.settings);
      case 'PUT /backtrack/progress':
        if (body.schemaVersion !== 2 || !validRounds(body.rounds, 5000)) return json({ message: 'Dados inválidos' }, 400);
        this.progress.set(user.id, {
          profile: body.profile, settings: body.settings, rounds: new Map(body.rounds.map((r: Round) => [r.id, r])),
        });
        return empty(204);
      case 'DELETE /backtrack/progress':
        this.progress.set(user.id, emptyProgress());
        return empty(204);
      default: return json({ message: `Cannot ${method} ${path}` }, 404);
    }
  }
}

function validRounds(rounds: Round[], max: number): boolean {
  return rounds.length <= max && rounds.every((r) => DAY.test(r.day) && r.id.length <= 64
    && r.visual.percent <= 100 && r.audio.percent <= 100 && r.speed >= 1 && r.speed <= 4);
}

/** One browser profile: its own cookie jar and its own connection. */
export class FakeBrowser {
  cookie: string | null = null;
  online = true;
  readonly requests: FakeRequest[] = [];
  readonly inits: RequestInit[] = [];
  /** Runs while the request is travelling, before the server sees it. */
  onRequest: ((req: FakeRequest) => unknown) | null = null;
  /** Runs after the server applied the request, before the app gets the answer. Throw to lose the answer. */
  onResponse: ((req: FakeRequest) => unknown) | null = null;

  constructor(private readonly api: FakeApi) {}

  readonly fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const path = String(input).replace(this.api.url, '');
    const req = { method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined };
    if (!this.online) throw new TypeError('Failed to fetch');
    this.requests.push(req);
    this.inits.push(init);
    await this.onRequest?.(req);
    const res = this.api.handle(req, this);
    await this.onResponse?.(req);
    return res;
  };

  /** Requests that change progress, as "METHOD path". */
  get writes(): string[] {
    return this.requests.filter((r) => r.method !== 'GET' && r.path.startsWith('/backtrack')).map((r) => `${r.method} ${r.path}`);
  }
}
