import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Builds the app for real: whether accounts are in or out is decided by the bundler.

const API_URL = 'https://api.example.test';

async function build(apiUrl) {
  const dir = await mkdtemp(join(tmpdir(), 'backtrack-build-'));
  // Set even when empty, so a developer's .env.local can't change the result.
  const env = { ...process.env, NODE_ENV: 'production', VITE_API_URL: apiUrl };
  await promisify(execFile)(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', dir], { env });
  const assets = (await readdir(join(dir, 'assets'))).filter((f) => f.endsWith('.js'));
  const scripts = (await Promise.all(assets.map((f) => readFile(join(dir, 'assets', f), 'utf8')))).join('\n');
  return { dir, scripts, serviceWorker: await readFile(join(dir, 'sw.js'), 'utf8') };
}

let without;
let withApi;
beforeAll(async () => {
  [without, withApi] = await Promise.all([build(''), build(API_URL)]);
}, 60_000);
afterAll(() => Promise.all([without, withApi].map((b) => b && rm(b.dir, { recursive: true, force: true }))));

describe('production build', () => {
  it('without VITE_API_URL contains no code that talks to the API', () => {
    for (const trace of ['/auth/', '/backtrack/progress', 'backtrack.sync', 'definir-senha']) {
      expect(without.scripts.includes(trace), trace).toBe(false);
      expect(withApi.scripts.includes(trace), trace).toBe(true);
    }
  });

  it('the service worker only serves the app’s own files', () => {
    // One route: page loads answered with the precached index.html. A runtime
    // caching rule, which could keep API answers, would add another.
    expect(withApi.serviceWorker.match(/registerRoute\(/g)).toHaveLength(1);
    expect(withApi.serviceWorker).toContain('NavigationRoute');
    expect(withApi.serviceWorker).not.toContain(API_URL);
  });
});
