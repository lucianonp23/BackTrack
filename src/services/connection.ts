/** Browser events that mean "a good moment to sync", plus writes made by other tabs. */
export function watchConnection({ onWake, onOtherTab }: { onWake(): void; onOtherTab(): void }): void {
  window.addEventListener('online', onWake);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') onWake();
  });
  // Coming back with the back button (e.g. from the Google login) can revive the page without loading it.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) onWake();
  });
  window.addEventListener('storage', onOtherTab);
}

/** One task at a time across every tab of the app; undefined where the browser can't do it. */
export function crossTabLock(name: string): (<T>(task: () => Promise<T>) => Promise<T>) | undefined {
  const locks: LockManager | undefined = navigator.locks;
  return locks && (async (task) => await locks.request(name, task));
}
