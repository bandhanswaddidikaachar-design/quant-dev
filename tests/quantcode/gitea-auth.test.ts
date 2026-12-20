import { describe, expect, it } from 'vitest';
import {
  extractGiteaAuthCredential,
  isQuantCodeRepoAllowed,
  parseQuantCodeAllowedRepos,
  verifyGiteaCredential,
  verifyGiteaRepoAccess,
  type GiteaAuthCredential,
} from '../../src/quantcode/gitea-auth.js';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('QuantCode Gitea auth helpers', () => {
  it('extracts only Gitea session cookies or Authorization tokens', () => {
    expect(extractGiteaAuthCredential({})).toBeNull();
    expect(extractGiteaAuthCredential({ 'x-quantcode-proxy': 'secret' })).toBeNull();
    expect(extractGiteaAuthCredential({ cookie: 'theme=dark' })).toBeNull();

    expect(
      extractGiteaAuthCredential({ cookie: 'theme=dark; i_like_gitea=abc123' }),
    ).toEqual({
      kind: 'cookie',
      headerName: 'cookie',
      headerValue: 'theme=dark; i_like_gitea=abc123',
    });

    expect(
      extractGiteaAuthCredential({ authorization: 'token gitea_pat_123' }),
    ).toEqual({
      kind: 'token',
      headerName: 'authorization',
      headerValue: 'token gitea_pat_123',
    });

    expect(
      extractGiteaAuthCredential({ Authorization: 'Bearer gitea_pat_456' }),
    ).toEqual({
      kind: 'token',
      headerName: 'authorization',
      headerValue: 'token gitea_pat_456',
    });

    expect(extractGiteaAuthCredential({ authorization: 'Basic abc' })).toBeNull();
  });

  it('verifies credentials and repo access against the Gitea API', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, headers: { ...(init?.headers as Record<string, string>) } });
      if (url.endsWith('/api/v1/user')) {
        const auth = (init?.headers as Record<string, string>)?.authorization;
        if (auth === 'token valid-token') return jsonResponse({ login: 'tester', id: 7 });
        return jsonResponse({ message: 'unauthorized' }, 401);
      }
      if (url.endsWith('/api/v1/repos/allowed/repo')) {
        const auth = (init?.headers as Record<string, string>)?.authorization;
        if (auth === 'token valid-token') return jsonResponse({ id: 1 });
        return jsonResponse({ message: 'not found' }, 404);
      }
      return jsonResponse({ message: 'unexpected' }, 500);
    }) as unknown as typeof fetch;

    const valid: GiteaAuthCredential = {
      kind: 'token',
      headerName: 'authorization',
      headerValue: 'token valid-token',
    };
    const invalid: GiteaAuthCredential = {
      kind: 'token',
      headerName: 'authorization',
      headerValue: 'token invalid-token',
    };

    await expect(
      verifyGiteaCredential({
        baseUrl: 'https://git.quantrinity.in/',
        credential: valid,
        fetchImpl,
      }),
    ).resolves.toEqual({ login: 'tester', id: 7 });

    await expect(
      verifyGiteaCredential({
        baseUrl: 'https://git.quantrinity.in',
        credential: invalid,
        fetchImpl,
      }),
    ).resolves.toBeNull();

    await expect(
      verifyGiteaRepoAccess({
        baseUrl: 'https://git.quantrinity.in',
        repoFullName: 'allowed/repo',
        credential: valid,
        fetchImpl,
      }),
    ).resolves.toBe(true);

    await expect(
      verifyGiteaRepoAccess({
        baseUrl: 'https://git.quantrinity.in',
        repoFullName: 'allowed/repo',
        credential: invalid,
        fetchImpl,
      }),
    ).resolves.toBe(false);

    await expect(
      verifyGiteaRepoAccess({
        baseUrl: 'https://git.quantrinity.in',
        repoFullName: 'bad/../escape',
        credential: valid,
        fetchImpl,
      }),
    ).resolves.toBe(false);

    await expect(
      verifyGiteaCredential({
        baseUrl: undefined,
        credential: valid,
        fetchImpl,
      }),
    ).resolves.toBeNull();

    expect(seen.some((call) => call.url.endsWith('/api/v1/user'))).toBe(true);
  });

  it('falls back to Gitea web session verification for session cookies', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url.endsWith('/api/v1/user')) {
        return jsonResponse({ message: 'Only signed in user is allowed to call APIs.' }, 403);
      }
      if (url.endsWith('/user/settings')) {
        if (headers.cookie === 'i_like_gitea=valid-session') {
          return new Response(
            '<html><div data-signed-in-username="session-user"></div></html>',
            { status: 200, headers: { 'content-type': 'text/html' } },
          );
        }
        return new Response('', { status: 303, headers: { location: '/user/login' } });
      }
      if (url.endsWith('/api/v1/repos/allowed/repo')) {
        return jsonResponse({ message: 'Only signed in user is allowed to call APIs.' }, 403);
      }
      if (url.endsWith('/allowed/repo')) {
        if (headers.cookie === 'i_like_gitea=valid-session') {
          return new Response('<html>repo</html>', { status: 200 });
        }
        return new Response('', { status: 303, headers: { location: '/user/login' } });
      }
      return jsonResponse({ message: 'unexpected' }, 500);
    }) as unknown as typeof fetch;

    const validCookie: GiteaAuthCredential = {
      kind: 'cookie',
      headerName: 'cookie',
      headerValue: 'i_like_gitea=valid-session',
    };
    const invalidCookie: GiteaAuthCredential = {
      kind: 'cookie',
      headerName: 'cookie',
      headerValue: 'i_like_gitea=stale-session',
    };

    await expect(
      verifyGiteaCredential({
        baseUrl: 'https://git.quantrinity.in',
        credential: validCookie,
        fetchImpl,
      }),
    ).resolves.toEqual({ login: 'session-user' });

    await expect(
      verifyGiteaCredential({
        baseUrl: 'https://git.quantrinity.in',
        credential: invalidCookie,
        fetchImpl,
      }),
    ).resolves.toBeNull();

    await expect(
      verifyGiteaRepoAccess({
        baseUrl: 'https://git.quantrinity.in',
        repoFullName: 'allowed/repo',
        credential: validCookie,
        fetchImpl,
      }),
    ).resolves.toBe(true);

    await expect(
      verifyGiteaRepoAccess({
        baseUrl: 'https://git.quantrinity.in',
        repoFullName: 'allowed/repo',
        credential: invalidCookie,
        fetchImpl,
      }),
    ).resolves.toBe(false);

    expect(calls).toContain('https://git.quantrinity.in/user/settings');
    expect(calls).toContain('https://git.quantrinity.in/allowed/repo');
  });

  it('parses allowRepos explicitly and fails closed when unconfigured or empty', () => {
    const unset = parseQuantCodeAllowedRepos(undefined);
    expect(unset).toEqual({ configured: false, allowAll: false, repos: new Set() });
    expect(isQuantCodeRepoAllowed(unset, 'qg-smoketest/qg-smoke-fixture')).toBe(false);

    const empty = parseQuantCodeAllowedRepos('  ,  ');
    expect(empty.configured).toBe(true);
    expect(empty.allowAll).toBe(false);
    expect(isQuantCodeRepoAllowed(empty, 'a/b')).toBe(false);

    const listed = parseQuantCodeAllowedRepos(
      'qg-smoketest/qg-smoke-fixture, QuantAdmin/Quant-Ecosystem\n# comment\ninvalid',
    );
    expect(listed.configured).toBe(true);
    expect(listed.allowAll).toBe(false);
    expect([...listed.repos].sort()).toEqual([
      'qg-smoketest/qg-smoke-fixture',
      'quantadmin/quant-ecosystem',
    ]);
    expect(isQuantCodeRepoAllowed(listed, 'QG-Smoketest/QG-Smoke-Fixture')).toBe(true);
    expect(isQuantCodeRepoAllowed(listed, 'other/repo')).toBe(false);

    const wildcard = parseQuantCodeAllowedRepos('*');
    expect(wildcard).toEqual({ configured: true, allowAll: true, repos: new Set() });
    expect(isQuantCodeRepoAllowed(wildcard, 'any/repo')).toBe(true);
    expect(isQuantCodeRepoAllowed(wildcard, 'not-a-repo')).toBe(false);
  });
});
