// Account actions for the UI: who is signed in, and what that does to the
// progress on this device. Failures reject with ApiError.

import type { ApiClient, Me } from '../data/api';
import type { SyncStatus, SyncedRepository } from '../data/syncedRepository';

export type AuthHash =
  | { kind: 'set-password'; token: string }
  | { kind: 'login-error'; code: string };

/** What the e-mail link and the Google login leave after the `#` in the address. */
export function readAuthHash(hash: string): AuthHash | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const token = params.get('definir-senha');
  if (token) return { kind: 'set-password', token };
  const code = params.get('erro-login');
  return code ? { kind: 'login-error', code } : null;
}

export class AccountStore {
  constructor(private readonly api: ApiClient, private readonly repo: SyncedRepository) {}

  get status(): SyncStatus { return this.repo.status; }

  subscribe(listener: () => void): () => void { return this.repo.subscribe(listener); }

  sync(): Promise<void> { return this.repo.sync(); }

  /** Sign-up and password recovery are the same step: a link to whoever controls the address. */
  requestLink(email: string): Promise<void> { return this.api.emailLink(email); }

  login(email: string, password: string): Promise<void> {
    return this.signIn(() => this.api.login(email, password));
  }

  setPassword(token: string, password: string): Promise<void> {
    return this.signIn(() => this.api.setPassword(token, password));
  }

  googleAvailable(): Promise<boolean> { return this.api.googleAvailable(); }

  /** Where to send the page for a Google login, or null if the API doesn't offer it. */
  async startGoogleLogin(): Promise<string | null> {
    if (!(await this.api.googleAvailable())) return null;
    this.repo.expectSignIn();
    return this.api.googleUrl;
  }

  /** Google login came back with an error. */
  googleLoginFailed(): void { this.repo.cancelSignIn(); }

  /** Needs the server: only it can end the session, since the page can't touch the cookie. */
  async signOut(): Promise<void> {
    await this.repo.exclusive(async () => {
      await this.api.logout();
      this.repo.signedOut();
    });
  }

  /** What `deleteAccount` would delete, to say so before asking for confirmation. */
  deletionScope(): Promise<Me> { return this.api.me(); }

  /** `id` is the account the person confirmed: the cookie may have changed hands since. */
  async deleteAccount(id: string): Promise<void> {
    await this.repo.exclusive(async () => {
      if ((await this.api.me()).id !== id) throw new Error('Signed in to a different account');
      await this.api.deleteAccount();
      this.repo.accountDeleted();
    });
  }

  private async signIn(request: () => Promise<void>): Promise<void> {
    await this.repo.exclusive(async () => {
      await request();
      this.repo.expectSignIn();
    });
    await this.repo.sync();
  }
}
