import { describe, expect, it } from 'vitest';
import { ApiClient, ApiError } from '../src/data/api';
import { readAuthHash } from '../src/state/account';

const answering = (respond: () => Response | Promise<Response>) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const client = new ApiClient('https://api.example.test/', async (url, init) => {
    calls.push({ url: String(url), init: init! });
    return respond();
  });
  return { client, calls };
};

describe('ApiClient', () => {
  it('sends the session cookie and bypasses the HTTP cache', async () => {
    const { client, calls } = answering(() => Response.json({ id: '1', email: 'a@b.c', apps: ['BackTrack'] }));
    await client.me();
    expect(calls[0]).toMatchObject({
      url: 'https://api.example.test/auth/me',
      init: { credentials: 'include', cache: 'no-store' },
    });
  });

  it('turns HTTP errors and network failures into ApiError with a status', async () => {
    const http = answering(() => Response.json({ message: 'x' }, { status: 429 }));
    await expect(http.client.emailLink('a@b.c')).rejects.toMatchObject({ status: 429 });
    const network = answering(() => { throw new TypeError('Failed to fetch'); });
    await expect(network.client.me()).rejects.toMatchObject({ status: 0 });
    await expect(network.client.me()).rejects.toBeInstanceOf(ApiError);
  });

  it('does not take a login page of a public Wi-Fi for a confirmation', async () => {
    const { client } = answering(() => new Response('<html>Welcome to Airport Wi-Fi</html>', { status: 200 }));
    await expect(client.clear()).rejects.toBeInstanceOf(ApiError);
    await expect(client.load()).rejects.toBeInstanceOf(ApiError);
  });
});

describe('readAuthHash', () => {
  it('reads what the e-mail link and the Google login leave in the address', () => {
    expect(readAuthHash('#definir-senha=abc_-123')).toEqual({ kind: 'set-password', token: 'abc_-123' });
    expect(readAuthHash('#erro-login=use_email')).toEqual({ kind: 'login-error', code: 'use_email' });
    expect(readAuthHash('')).toBeNull();
    expect(readAuthHash('#definir-senha=')).toBeNull();
    expect(readAuthHash('#other')).toBeNull();
  });
});
