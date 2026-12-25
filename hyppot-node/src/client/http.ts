import { HyppotAuthorizationError, HyppotError, HyppotRetryLaterError, HyppotValidationError } from './errors';

export interface HttpOptions {
  baseUrl: string | URL;
  apiKey: string;
  environment?: string;
  pathPrefix: string;
  sdkVersion: string;
  timeout: number;
  fetch: typeof fetch;
}

export interface Http {
  get<T>(path: string): Promise<T>;
  post(path: string, body: unknown): Promise<void>;
}

export function createHttp({ baseUrl, apiKey, environment, pathPrefix, sdkVersion, timeout, fetch }: HttpOptions): Http {
  const prefix = pathPrefix.replace(/^\/+|\/+$/g, '');
  const root = new URL(prefix ? `/${prefix}/` : '/', baseUrl);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-API-KEY': apiKey,
    // Tells the server this client evaluates targeting conditions, so it serves them instead of closing targeted rollouts (ADR 0016).
    'X-Hyppot-Sdk-Version': sdkVersion,
    ...(environment ? { 'X-Hyppot-Environment': environment } : {}),
  };

  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    const response = await fetch(new URL(path, root), {
      method,
      headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      // A redirect would carry the API key header to wherever it points, also another host.
      redirect: 'manual',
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
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location') ?? '';
    // Without a valid key the admin cookie scheme sends the SDK to the sign-in page.
    if (/\/Identity\/Account\/Login|ReturnUrl=/i.test(location)) throw authFailed();
    throw new HyppotError(
      `Hyppot answered ${response.status} with a redirect to ${location}; the SDK follows no redirects (they would take the API key along), so set baseUrl to the address Hyppot answers at`,
      response.status);
  }
  if ((response.headers.get('content-type') ?? '').startsWith('text/html')) throw authFailed();
  if (response.status === 401 || response.status === 403) {
    // A 403 also says the key belongs to another environment than the one asked for (ADR 0027).
    throw authFailed(serverError(await response.text()));
  }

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

const authFailed = (reason?: string) =>
  new HyppotAuthorizationError(`Hyppot SDK authentication failed${reason ? `: ${reason}` : ', invalid API key provided'}`);

function parse(body: string): { errors?: Record<string, string[]>; error?: string } {
  try {
    return JSON.parse(body) ?? {};
  } catch {
    return {};
  }
}

/** The message of `{ "error": "..." }`, the body of a refusal that is not a field validation. */
const serverError = (body: string): string | undefined => {
  const { error } = parse(body);
  return typeof error === 'string' ? error : undefined;
};

function validationErrors(body: string): Record<string, string[]> {
  const { errors } = parse(body);
  if (errors) return errors;
  const error = serverError(body);
  return error ? { '': [error] } : {};
}
