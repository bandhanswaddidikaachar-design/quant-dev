export interface GiteaAuthUser {
  readonly login: string;
  readonly id?: number;
  readonly isAdmin?: boolean;
}

export interface GiteaAuthCredential {
  readonly kind: 'cookie' | 'token';
  readonly headerName: 'cookie' | 'authorization';
  readonly headerValue: string;
}

export interface GiteaAuthOptions {
  readonly baseUrl: string | undefined;
  readonly credential: GiteaAuthCredential;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs?: number;
}

export interface GiteaRepoAccessOptions extends GiteaAuthOptions {
  readonly repoFullName: string;
}

export interface QuantCodeAllowedRepos {
  readonly configured: boolean;
  readonly allowAll: boolean;
  readonly repos: ReadonlySet<string>;
}

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GITEA_SESSION_COOKIE_RE = /(?:^|;\s*)i_like_gitea=/;
const DEFAULT_AUTH_TIMEOUT_MS = 8000;

function headerValue(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim();
  }
  return undefined;
}

export function extractGiteaAuthCredential(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): GiteaAuthCredential | null {
  const authorization = headerValue(headers, 'authorization');
  if (authorization) {
    const match = /^(?:token|bearer)\s+(\S+)$/i.exec(authorization);
    if (match?.[1]) {
      return {
        kind: 'token',
        headerName: 'authorization',
        headerValue: `token ${match[1]}`,
      };
    }
  }
  const cookie = headerValue(headers, 'cookie');
  if (cookie && GITEA_SESSION_COOKIE_RE.test(cookie)) {
    return {
      kind: 'cookie',
      headerName: 'cookie',
      headerValue: cookie,
    };
  }
  return null;
}

function normalizedBaseUrl(raw: string | undefined): string {
  const value = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  if (!/^https?:\/\/[^\s/]+/i.test(value)) return '';
  return value;
}

function authHeaders(credential: GiteaAuthCredential): Record<string, string> {
  return {
    accept: 'application/json',
    [credential.headerName]: credential.headerValue,
  };
}

export function normalizeQuantCodeRepoFullName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!REPO_RE.test(trimmed) || trimmed.includes('..')) return '';
  return trimmed.toLowerCase();
}

async function verifyCookieWebSession(
  baseUrl: string,
  credential: GiteaAuthCredential,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<GiteaAuthUser | null> {
  const res = await fetchImpl(`${baseUrl}/user/settings`, {
    method: 'GET',
    headers: {
      accept: 'text/html',
      cookie: credential.headerValue,
    },
    redirect: 'manual',
    signal,
  });
  if (!res.ok) return null;
  const html = await res.text();
  const signedIn =
    /data-signed-in-username="([^"]+)"/.exec(html)?.[1] ??
    /name="name"[^>]*value="([^"]+)"/.exec(html)?.[1];
  const login = typeof signedIn === 'string' ? signedIn.trim() : '';
  if (!login) return null;
  return { login };
}

export async function verifyGiteaCredential(
  options: GiteaAuthOptions,
): Promise<GiteaAuthUser | null> {
  const baseUrl = normalizedBaseUrl(options.baseUrl);
  if (!baseUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_AUTH_TIMEOUT_MS,
  );
  try {
    const res = await options.fetchImpl(`${baseUrl}/api/v1/user`, {
      method: 'GET',
      headers: authHeaders(options.credential),
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.ok) {
      const data = (await res.json()) as { login?: unknown; id?: unknown; is_admin?: unknown };
      if (!data || typeof data.login !== 'string' || data.login.trim().length === 0) return null;
      return {
        login: data.login.trim(),
        ...(typeof data.id === 'number' ? { id: data.id } : {}),
        ...(data.is_admin === true ? { isAdmin: true } : {}),
      };
    }
    if (options.credential.kind === 'cookie') {
      return await verifyCookieWebSession(baseUrl, options.credential, options.fetchImpl, controller.signal);
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyGiteaRepoAccess(
  options: GiteaRepoAccessOptions,
): Promise<boolean> {
  const baseUrl = normalizedBaseUrl(options.baseUrl);
  if (!baseUrl) return false;
  const normalized = normalizeQuantCodeRepoFullName(options.repoFullName);
  if (!normalized) return false;
  const [owner, name] = normalized.split('/');
  if (!owner || !name) return false;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_AUTH_TIMEOUT_MS,
  );
  try {
    const res = await options.fetchImpl(
      `${baseUrl}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
      {
        method: 'GET',
        headers: authHeaders(options.credential),
        redirect: 'manual',
        signal: controller.signal,
      },
    );
    if (res.ok) return true;
    if (options.credential.kind !== 'cookie') return false;
    const webRes = await options.fetchImpl(
      `${baseUrl}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
      {
        method: 'GET',
        headers: {
          accept: 'text/html',
          cookie: options.credential.headerValue,
        },
        redirect: 'manual',
        signal: controller.signal,
      },
    );
    return webRes.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function parseQuantCodeAllowedRepos(
  src: readonly string[] | string | undefined,
): QuantCodeAllowedRepos {
  if (src === undefined) {
    return { configured: false, allowAll: false, repos: new Set<string>() };
  }
  let items: string[];
  if (typeof src === 'string') {
    items = src
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*$/, ''))
      .flatMap((line) => line.split(/[,\s]+/));
  } else if (Array.isArray(src)) {
    items = src.flatMap((entry) => String(entry).split(/[,\s]+/));
  } else {
    items = [];
  }
  const repos = new Set<string>();
  let allowAll = false;
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed === '*') {
      allowAll = true;
      continue;
    }
    const normalized = normalizeQuantCodeRepoFullName(trimmed);
    if (normalized) repos.add(normalized);
  }
  return { configured: true, allowAll, repos };
}

export function isQuantCodeRepoAllowed(
  allowed: QuantCodeAllowedRepos,
  repoFullName: unknown,
): boolean {
  if (!allowed.configured) return false;
  if (allowed.allowAll) return normalizeQuantCodeRepoFullName(repoFullName).length > 0;
  const normalized = normalizeQuantCodeRepoFullName(repoFullName);
  if (!normalized) return false;
  return allowed.repos.has(normalized);
}
