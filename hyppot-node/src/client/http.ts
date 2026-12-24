import { HyppotAuthorizationError, HyppotError, HyppotRetryLaterError, HyppotValidationError } from './errors';

export interface HttpOptions {
  baseUrl: string | URL;
  apiKey: string;
  pathPrefix: string;
  sdkVersion: string;
  timeout: number;
  fetch: typeof fetch;
}

export interface Http {
  get<T>(path: string): Promise<T>;
  post(path: string, body: unknown): Promise<void>;
}

const authFailed = () => new HyppotAuthorizationError('Hyppot SDK authentication failed, invalid API key provided');

export function createHttp({ baseUrl, apiKey, pathPrefix, sdkVersion, timeout, fetch }: HttpOptions): Http {
  const prefix = pathPrefix.replace(/^\/+|\/+$/g, '');
  const root = new URL(prefix ? `/${prefix}/` : '/', baseUrl);
  const headers = {
    Accept: 'application/json',
    'X-API-KEY': apiKey,
    // Tells the server this client evaluates targeting conditions, so it serves them instead of closing targeted rollouts (ADR 0016).
    'X-Hyppot-Sdk-Version': sdkVersion,
  };

  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    const response = await fetch(new URL(path, root), {
      method,
      headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    await ensureSuccess(response);
    return response;
  }

  return {
    async get<T>(path: string) {
      const text = await (await send('GET', path)).text();
      if (!text.trim()) throw new HyppotError('Hyppot returned an empty response', 200);
      return JSON.parse(text) as T;
    },
    async post(path, body) {
      await send('POST', path, body);
    },
  };
}

async function ensureSuccess(response: Response): Promise<void> {
  // Without a valid key the admin cookie scheme redirects to the login page, which fetch follows to HTML.
  const redirectedToLogin = response.redirected && /\/Identity\/Account\/Login|ReturnUrl=/i.test(response.url);
  const html = (response.headers.get('content-type') ?? '').startsWith('text/html');
  if (response.status === 401 || response.status === 403 || redirectedToLogin || html) throw authFailed();

  if (response.status === 400) {
    const body = await response.text();
    throw new HyppotValidationError(validationErrors(body), body);
  }
  if (response.status === 429 || response.status === 503) {
    throw new HyppotRetryLaterError(response.status, retryAfter(response.headers.get('retry-after')), await response.text());
  }
  // 202: tracking accepted into the server's queue (ADR 0010).
  if (response.status !== 200 && response.status !== 202) {
    throw new HyppotError(`Unexpected error: Hyppot returned ${response.status}`, response.status, await response.text());
  }
}

/** Reads Retry-After as seconds or an HTTP date, in milliseconds. */
function retryAfter(value: string | null): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const date = Date.parse(text);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function validationErrors(body: string): Record<string, string[]> {
  try {
    return (JSON.parse(body) as { errors?: Record<string, string[]> }).errors ?? {};
  } catch {
    return {};
  }
}
