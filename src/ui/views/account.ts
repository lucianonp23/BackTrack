import { ApiError } from '../../data/api';
import type { SyncStatus } from '../../data/syncedRepository';
import type { AccountStore, AuthHash } from '../../state/account';
import type { AppContext } from '../context';
import { confirmDialog, el, setText, toast } from '../dom';

const MIN_PASSWORD = 10;

const ERRORS: Record<number, string> = {
  0: 'Can’t reach the server. Check your connection and try again.',
  429: 'Too many attempts. Wait a few minutes and try again.',
  503: 'The email couldn’t be sent. Try again in a few minutes.',
};

/** `specific` covers the statuses whose meaning depends on the request. */
function describeError(err: unknown, specific: Record<number, string> = {}): string {
  const status = err instanceof ApiError ? err.status : -1;
  return specific[status] ?? ERRORS[status] ?? 'Something went wrong. Try again.';
}

const changes = (n: number): string => `${n} change${n === 1 ? '' : 's'}`;

function when(iso: string): string {
  const at = new Date(iso);
  const today = at.toDateString() === new Date().toDateString();
  return at.toLocaleString(undefined, {
    hour: '2-digit', minute: '2-digit', ...(today ? {} : { month: 'short', day: 'numeric' }),
  });
}

function describeStatus({ session, email, phase, pending, lastSyncedAt }: SyncStatus): string {
  if (session === 'expired') {
    return `Your session expired. Sign in again to sync${pending ? `; ${changes(pending)} saved on this device` : ''}.`;
  }
  if (session === 'none') {
    return email
      ? `Signed out. The progress on this device belongs to ${email}.`
      : 'Sign in to keep your progress on all your devices.';
  }
  if (phase === 'syncing') return 'Syncing…';
  if (phase === 'offline') return pending ? `Offline. ${changes(pending)} will sync later.` : 'Offline. Your progress is saved on this device.';
  if (phase === 'error') return `Couldn’t sync. Trying again soon${pending ? `; ${changes(pending)} saved on this device` : ''}.`;
  if (pending) return `${changes(pending)} to sync`;
  return lastSyncedAt ? `Synced at ${when(lastSyncedAt)}` : 'Synced';
}

export function setupAccount({ router }: AppContext, account: AccountStore): { handleHash(hash: AuthHash): void } {
  const email = el<HTMLInputElement>('#account-email');
  const password = el<HTMLInputElement>('#account-password');
  const newPassword = el<HTMLInputElement>('#new-password');
  /** From the e-mail link. Only ever in memory. */
  let linkToken: string | null = null;

  function message(selector: string, text: string, isError = false): void {
    const p = el(selector);
    p.textContent = text;
    p.classList.toggle('error', isError);
  }

  function clearMessages(): void {
    message('#login-message', '');
    message('#link-message', '');
    message('#password-message', '');
  }

  /** Run a request with its button disabled, so a double tap can't send it twice. */
  async function busy(selector: string, task: () => Promise<void>): Promise<void> {
    const button = el<HTMLButtonElement>(selector);
    if (button.disabled) return;
    button.disabled = true;
    try {
      await task();
    } finally {
      button.disabled = false;
    }
  }

  function renderCard(): void {
    const status = account.status;
    const active = status.session === 'active';
    setText('#account-title', status.session === 'none' ? 'Not signed in' : status.email ?? '');
    setText('#account-status', describeStatus(status));
    setText('#btn-account-open', status.email ? 'Sign in again' : 'Sign in or create an account');
    el('#btn-account-open').hidden = active;
    for (const id of ['#btn-sync-now', '#btn-sign-out', '#btn-delete-account']) el(id).hidden = !active;
    setText('#data-note', status.session === 'none'
      ? 'All data stays on this device.'
      : 'Your progress is saved on this device and in your account.');
    el('#home-session').hidden = status.session !== 'expired';
  }

  function signedIn(text: string): void {
    password.value = '';
    newPassword.value = '';
    toast(account.status.session === 'active' ? text : 'Signed in. Your progress will sync when the server answers.');
  }

  el('#account-card').hidden = false;
  account.subscribe(renderCard);
  renderCard();

  router.onShow('account', () => {
    clearMessages();
    email.value ||= account.status.email ?? '';
    // Offered only while the API has it set up. Left as it was when the API can't be reached.
    account.googleAvailable().then((yes) => { el('#btn-google').hidden = !yes; }, () => {});
  });

  el('#login-form').addEventListener('submit', (e) => {
    e.preventDefault();
    clearMessages();
    void busy('#btn-login', async () => {
      try {
        await account.login(email.value, password.value);
        signedIn('Signed in');
        router.show('settings');
      } catch (err) {
        message('#login-message', describeError(err, {
          400: 'Check the email address and password.',
          401: 'Wrong email or password.',
        }), true);
      }
    });
  });

  el('#btn-google').addEventListener('click', () => {
    clearMessages();
    void busy('#btn-google', async () => {
      try {
        const url = await account.startGoogleLogin();
        if (url) location.assign(url);
        else message('#login-message', 'Google sign-in isn’t available. Use your email instead.', true);
      } catch (err) {
        message('#login-message', describeError(err), true);
      }
    });
  });

  el('#btn-email-link').addEventListener('click', () => {
    clearMessages();
    if (!email.reportValidity()) return;
    void busy('#btn-email-link', async () => {
      try {
        await account.requestLink(email.value);
        message('#link-message', `Link sent to ${email.value}. It works for 30 minutes.`);
      } catch (err) {
        message('#link-message', describeError(err, { 400: 'Check the email address.' }), true);
      }
    });
  });

  el('#password-form').addEventListener('submit', (e) => {
    e.preventDefault();
    clearMessages();
    void busy('#btn-set-password', async () => {
      try {
        await account.setPassword(linkToken ?? '', newPassword.value);
        linkToken = null;
        signedIn('Password saved. You’re signed in.');
        router.show('settings');
      } catch (err) {
        const text = describeError(err, { 400: 'This link has expired or was already used. Ask for a new one.' });
        // A new link is asked for on the other screen; the password can be retried here.
        if (err instanceof ApiError && err.status === 400 && newPassword.value.length >= MIN_PASSWORD) {
          router.show('account');
          message('#link-message', text, true);
        } else {
          message('#password-message', text, true);
        }
      }
    });
  });

  el('#btn-sync-now').addEventListener('click', () => void busy('#btn-sync-now', () => account.sync()));

  el('#btn-sign-out').addEventListener('click', () => void busy('#btn-sign-out', async () => {
    const { pending } = account.status;
    const text = `${pending ? `${changes(pending)} not synced yet. ` : ''}Your progress stays on this device and syncs again when you sign back in.`;
    if (!(await confirmDialog(text, 'Sign out'))) return;
    try {
      await account.signOut();
      toast('Signed out');
    } catch (err) {
      toast(describeError(err));
    }
  }));

  el('#btn-delete-account').addEventListener('click', () => void busy('#btn-delete-account', async () => {
    try {
      const scope = await account.deletionScope();
      const text = `Delete the account ${scope.email}? This erases its data in every app that uses it: ${scope.apps.join(', ')}. `
        + 'The progress on this device stays until you erase it. This cannot be undone.';
      if (!(await confirmDialog(text, 'Delete account'))) return;
      await account.deleteAccount(scope.id);
      toast('Account deleted');
    } catch (err) {
      toast(describeError(err, { 401: 'Your session expired. Sign in again first.' }));
      // Lets the usual path notice an expired session.
      void account.sync();
    }
  }));

  return {
    handleHash(hash) {
      if (hash.kind === 'set-password') {
        linkToken = hash.token;
        router.show('password');
        newPassword.focus();
        return;
      }
      account.googleLoginFailed();
      router.show('account');
      message('#login-message', hash.code === 'use_email'
        ? 'That Google account can’t be used directly. Ask for a link by email instead.'
        : 'Google sign-in didn’t work. Try again or use your email.', true);
    },
  };
}
