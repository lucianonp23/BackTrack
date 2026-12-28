// HTTP client for the personal API. Knows routes and status codes, nothing about sync.

import type { Profile, ProgressSnapshot, Round, Settings } from '../domain/types';
import { parseSnapshot } from './schema';

export interface Account {
  id: string;
  email: string;
}

export interface Me extends Account {
  /** Every app sharing this account; deleting it deletes their data too. */
  apps: string[];
}

/** `profile` and `settings` are null until some device has sent them. */
export interface RemoteProgress {
  profile: Profile | null;
  settings: Settings | null;
  rounds: Round[];
}

/** `status` is the HTTP status, or 0 when the API could not be reached. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Limits set by the API's contract. */
export const MAX_ROUNDS_PER_POST = 500;
export const MAX_ROUNDS_PER_REPLACE = 5000;

const TIMEOUT_MS = 20_000;
/** Whole-progress transfers can take a while on a slow connection. */
const BULK_TIMEOUT_MS = 120_000;
const PROGRESS = '/backtrack/progress';

interface CallOptions {
  body?: unknown;
  timeoutMs?: number;
}

export class ApiClient {
  private readonly baseUrl: string;

  constructor(baseUrl: string, private readonly fetchFn: typeof fetch = (input, init) => fetch(input, init)) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async me(): Promise<Me> {
    return (await this.json('GET', '/auth/me')) as Me;
  }

  async emailLink(email: string): Promise<void> {
    await this.call('POST', '/auth/email-link', 202, { body: { email } });
  }

  async setPassword(token: string, password: string): Promise<void> {
    await this.call('POST', '/auth/password', 204, { body: { token, password } });
  }

  async login(email: string, password: string): Promise<void> {
    await this.call('POST', '/auth/login', 204, { body: { email, password } });
  }

  async logout(): Promise<void> {
    await this.call('POST', '/auth/logout', 204);
  }

  async deleteAccount(): Promise<void> {
    await this.call('DELETE', '/auth/me', 204);
  }

  /** Google login is a full-page navigation to this address. */
  get googleUrl(): string {
    return `${this.baseUrl}/auth/google?app=backtrack`;
  }

  /**
   * Navigating to a Google login the API doesn't have would strand the person on
   * a JSON error page. When it is set up the API answers with a redirect, which
   * `redirect: 'manual'` reports without following.
   */
  async googleAvailable(): Promise<boolean> {
    const res = await this.send(this.googleUrl, { redirect: 'manual', credentials: 'omit', cache: 'no-store' });
    return res.type === 'opaqueredirect';
  }

  async load(): Promise<RemoteProgress> {
    const raw = (await this.json('GET', PROGRESS, { timeoutMs: BULK_TIMEOUT_MS })) as Partial<RemoteProgress>;
    const { profile, settings, rounds } = parseSnapshot(raw);
    return { profile: raw.profile ? profile : null, settings: raw.settings ? settings : null, rounds };
  }

  async appendRounds(rounds: Round[]): Promise<void> {
    await this.call('POST', `${PROGRESS}/rounds`, 204, { body: { rounds } });
  }

  /** Returns the version the server kept: ours, or a more recent one from another device. */
  async saveProfile(profile: Profile): Promise<Profile> {
    return (await this.json('PUT', `${PROGRESS}/profile`, { body: profile })) as Profile;
  }

  async saveSettings(settings: Settings): Promise<Settings> {
    return (await this.json('PUT', `${PROGRESS}/settings`, { body: settings })) as Settings;
  }

  async replace(snapshot: ProgressSnapshot): Promise<void> {
    await this.call('PUT', PROGRESS, 204, { body: snapshot, timeoutMs: BULK_TIMEOUT_MS });
  }

  async clear(): Promise<void> {
    await this.call('DELETE', PROGRESS, 204);
  }

  private async json(method: string, path: string, options?: CallOptions): Promise<unknown> {
    const res = await this.call(method, path, 200, options);
    try {
      return await res.json();
    } catch {
      throw new ApiError(res.status, 'Unreadable answer');
    }
  }

  /** The exact status is checked so that a Wi-Fi login page can't pass for a confirmation. */
  private async call(
    method: string, path: string, expected: number, { body, timeoutMs = TIMEOUT_MS }: CallOptions = {},
  ): Promise<Response> {
    const res = await this.send(this.baseUrl + path, {
      method,
      credentials: 'include',
      cache: 'no-store',
      signal: 'timeout' in AbortSignal ? AbortSignal.timeout(timeoutMs) : null,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (res.status !== expected) throw new ApiError(res.status, `${method} ${path} answered ${res.status}`);
    return res;
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchFn(url, init);
    } catch (err) {
      throw new ApiError(0, `API unreachable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
