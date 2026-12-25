import { strict as assert } from 'node:assert';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHyppot, HyppotAuthorizationError, HyppotError, HyppotValidationError } from '../src';
import { version } from '../src/version';

const experiment = {
  id: 'checkout', isActive: true, variables: [], trackedConversions: [], baselineVariantId: 'a', targeting: [],
  segmentIds: [], customTargeting: [], currentPhase: 1,
  variants: [
    { id: 'a', audience: { percentage: 50, includeList: [], excludeList: [], conditions: [] }, variables: [{ name: 'color', value: 'red' }] },
    { id: 'b', audience: { percentage: 50, includeList: ['vip'], excludeList: [], conditions: [] }, variables: [{ name: 'color', value: 'blue' }] },
  ],
};
const toggle = {
  id: 'new-search', offConfiguration: [{ name: 'limit', value: 10 }], onConfiguration: [{ name: 'limit', value: 50 }],
  audience: { percentage: 0, includeList: ['vip'], excludeList: [], conditions: [] }, trackedConversions: [],
};

interface Call { url: string; init: RequestInit }

function fakeFetch(respond: (url: string) => Response | Promise<Response> = definitions()) {
  const calls: Call[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond(String(input));
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
}

function definitions(experiments: unknown[] = [experiment], toggles: unknown[] = [toggle]) {
  return (url: string) => Response.json(url.endsWith('/experiment') ? experiments : toggles);
}

// A failed preload is reported to onError; the tests that check it pass their own.
const options = { baseUrl: 'https://hyppot.example.com', apiKey: 'key-1', onError: () => {} };

test('the version in the code is the version of the package', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string };
  assert.equal(version, pkg.version);
});

test('definitions are downloaded once with the API key and the SDK version, under the path prefix', async () => {
  const { calls, fetch } = fakeFetch();
  const hyppot = createHyppot({ ...options, pathPrefix: '/ab/', fetch });
  await hyppot.resolveExperiment('checkout', 'u1');
  await hyppot.resolveFeatureToggle('new-search', 'u1');
  assert.deepEqual(calls.map((c) => c.url).sort(), [
    'https://hyppot.example.com/ab/experiment', 'https://hyppot.example.com/ab/featureToggle']);
  for (const { init } of calls) {
    assert.equal(init.method, 'GET');
    assert.deepEqual(init.headers, { Accept: 'application/json', 'X-API-KEY': 'key-1', 'X-Hyppot-Sdk-Version': version });
  }
});

test('the environment from the options goes with every request in X-Hyppot-Environment', async () => {
  const { calls, fetch } = fakeFetch((url) => url.includes('/statistics/') ? Response.json({})
    : url.includes('/track/') ? new Response(null, { status: 202 }) : definitions()(url));
  const hyppot = createHyppot({ ...options, environment: 'staging', fetch });
  await hyppot.resolveExperiment('checkout', 'u1');
  await hyppot.trackConversion({ user: 'u1', conversionType: 'purchase' });
  await hyppot.getSampleRatio('checkout');
  assert.ok(calls.length >= 4);
  for (const { init } of calls) assert.equal((init.headers as Record<string, string>)['X-Hyppot-Environment'], 'staging');
});

test('an unknown environment is a validation error with the message of the server', async () => {
  const body = { error: 'Unknown environment stagin' };
  const hyppot = createHyppot({ ...options, environment: 'stagin', fetch: fakeFetch(() => Response.json(body, { status: 400 })).fetch });
  await assert.rejects(hyppot.resolveExperiment('checkout', 'u1'), (e) =>
    e instanceof HyppotValidationError && e.message.includes('Unknown environment stagin'));
});

test('a key of another environment is an authorization error with the message of the server', async () => {
  const body = { error: 'This API key belongs to environment production, not staging' };
  const hyppot = createHyppot({ ...options, environment: 'staging', fetch: fakeFetch(() => Response.json(body, { status: 403 })).fetch });
  await assert.rejects(hyppot.resolveExperiment('checkout', 'u1'), (e) =>
    e instanceof HyppotAuthorizationError && e.message.includes('belongs to environment production, not staging'));
});

test('the default path prefix is hyppot', async () => {
  const { calls, fetch } = fakeFetch();
  await createHyppot({ ...options, fetch }).resolveExperiment('checkout', 'u1');
  assert.ok(calls.every((c) => c.url.startsWith('https://hyppot.example.com/hyppot/')));
});

test('an experiment resolves locally to a variant with its variables', async () => {
  const hyppot = createHyppot({ ...options, fetch: fakeFetch().fetch });
  const variant = await hyppot.resolveExperiment('checkout', 'vip');
  assert.equal(variant?.rollout, 'checkout');
  assert.equal(variant?.variant, 'b');
  assert.equal(variant?.getVariableValue('color'), 'blue');
  assert.equal(variant?.getVariableValue('missing'), null);
  assert.equal(variant?.isEnabled, false);
});

test('an unknown or inactive experiment resolves to undefined', async () => {
  const fetch = fakeFetch(definitions([{ ...experiment, id: 'stopped', isActive: false }])).fetch;
  const hyppot = createHyppot({ ...options, fetch });
  assert.equal(await hyppot.resolveExperiment('stopped', 'vip'), undefined);
  assert.equal(await hyppot.resolveExperiment('unknown', 'vip'), undefined);
});

test('a feature toggle resolves to On or Off with the matching configuration', async () => {
  const hyppot = createHyppot({ ...options, fetch: fakeFetch().fetch });
  const on = await hyppot.resolveFeatureToggle('new-search', 'vip');
  const off = await hyppot.resolveFeatureToggle('new-search', 'u1');
  assert.deepEqual([on.variant, on.isEnabled, on.getVariableValue('limit')], ['On', true, 50]);
  assert.deepEqual([off.variant, off.isEnabled, off.getVariableValue('limit')], ['Off', false, 10]);
});

test('an unknown feature toggle throws, as in Hyppot.Sdk', async () => {
  const hyppot = createHyppot({ ...options, fetch: fakeFetch().fetch });
  await assert.rejects(hyppot.resolveFeatureToggle('unknown', 'u1'), (e) => e instanceof HyppotError && /unknown not found/.test(e.message));
});

test('a refused API key is an authorization error', async () => {
  const responses = [
    () => new Response(null, { status: 401 }),
    () => new Response(null, { status: 403 }),
    () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
  ];
  for (const respond of responses) {
    const hyppot = createHyppot({ ...options, fetch: fakeFetch(respond).fetch });
    await assert.rejects(hyppot.resolveExperiment('checkout', 'u1'), HyppotAuthorizationError);
  }
});

async function listen(answer: (response: ServerResponse) => void): Promise<{ url: string; apiKeys: (string | undefined)[]; close: () => void }> {
  const apiKeys: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    apiKeys.push(request.headers['x-api-key'] as string | undefined);
    answer(response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, apiKeys, close: () => server.close() };
}

for (const status of [302, 307]) {
  test(`a ${status} redirect to another address is not followed, so the API key stays with Hyppot`, async () => {
    const elsewhere = await listen((response) => response.end('{}'));
    const hyppot = await listen((response) => response.writeHead(status, { location: `${elsewhere.url}hyppot/track/impression` }).end());
    try {
      const client = createHyppot({ baseUrl: hyppot.url, apiKey: 'secret-key', onError: () => {} });
      await assert.rejects(client.trackImpression({ experiment: 'e', variant: 'v', user: 'u' }),
        (error: unknown) => error instanceof HyppotError && error.message.includes(elsewhere.url));
      assert.deepEqual([...new Set(hyppot.apiKeys)], ['secret-key']);
      assert.deepEqual(elsewhere.apiKeys, []);
    } finally {
      elsewhere.close();
      hyppot.close();
    }
  });
}

test('a redirect to the login page is an authorization error', async () => {
  const hyppot = await listen((response) => response.writeHead(302, { location: '/Identity/Account/Login?ReturnUrl=%2Fhyppot' }).end());
  try {
    const client = createHyppot({ baseUrl: hyppot.url, apiKey: 'secret-key' });
    await assert.rejects(client.resolveExperiment('checkout', 'u1'), HyppotAuthorizationError);
  } finally {
    hyppot.close();
  }
});

test('a bad request carries the validation errors of the server', async () => {
  const body = { errors: { userId: ['Too long.'], '': ['Unknown.'] } };
  const hyppot = createHyppot({ ...options, fetch: fakeFetch(() => Response.json(body, { status: 400 })).fetch });
  await assert.rejects(hyppot.resolveExperiment('checkout', 'u1'), (e) =>
    e instanceof HyppotValidationError && e.errors.userId[0] === 'Too long.' && e.message.includes('Unknown.'));
});

test('another status is an error with the response text', async () => {
  const hyppot = createHyppot({ ...options, fetch: fakeFetch(() => new Response('boom', { status: 500 })).fetch });
  await assert.rejects(hyppot.resolveExperiment('checkout', 'u1'), (e) =>
    e instanceof HyppotError && e.status === 500 && e.body === 'boom');
});

test('after a failed refresh the last known definitions are used and the error goes to onError', async () => {
  let down = false;
  const errors: unknown[] = [];
  const { fetch } = fakeFetch((url) => down ? new Response('down', { status: 503 }) : definitions()(url));
  const hyppot = createHyppot({ ...options, fetch, cacheLifetime: 0, onError: (e) => errors.push(e) });
  await hyppot.resolveExperiment('checkout', 'vip');
  down = true;
  assert.equal((await hyppot.resolveExperiment('checkout', 'vip'))?.variant, 'b');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof HyppotError && errors[0].status === 503);
  assert.equal((await hyppot.resolveExperiment('checkout', 'vip'))?.variant, 'b');
});

test('refresh downloads new definitions now', async () => {
  let percentage = 0;
  const { fetch } = fakeFetch((url) => definitions([], [{ ...toggle, audience: { ...toggle.audience, percentage } }])(url));
  const hyppot = createHyppot({ ...options, fetch });
  assert.equal((await hyppot.resolveFeatureToggle('new-search', 'u1')).isEnabled, false);
  percentage = 100;
  await hyppot.refresh();
  assert.equal((await hyppot.resolveFeatureToggle('new-search', 'u1')).isEnabled, true);
});

test('clearCache drops the definitions, so the next resolve downloads new ones', async () => {
  let percentage = 0;
  const { calls, fetch } = fakeFetch((url) => definitions([], [{ ...toggle, audience: { ...toggle.audience, percentage } }])(url));
  const hyppot = createHyppot({ ...options, fetch });
  assert.equal((await hyppot.resolveFeatureToggle('new-search', 'u1')).isEnabled, false);
  percentage = 100;
  hyppot.clearCache();
  assert.equal(calls.length, 2);
  assert.equal((await hyppot.resolveFeatureToggle('new-search', 'u1')).isEnabled, true);
  assert.equal(calls.length, 4);
});

test('a request that hangs fails after the timeout, so a stuck refresh does not hold back the next one', async () => {
  const hanging = (_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });
  const hyppot = createHyppot({ ...options, timeout: 20, fetch: hanging as typeof globalThis.fetch });
  // The timeout's timer does not keep Node running, as it should not in an application.
  const keepAlive = setTimeout(() => {}, 1000);
  await assert.rejects(hyppot.resolveExperiment('checkout', 'u1'), { name: 'TimeoutError' });
  clearTimeout(keepAlive);
});

const settled = () => new Promise((resolve) => setImmediate(resolve));

test('the definitions are downloaded when the client is created, so the first resolve makes no request', async () => {
  const { calls, fetch } = fakeFetch();
  const hyppot = createHyppot({ ...options, fetch });
  await settled();
  assert.equal(calls.length, 2);
  assert.equal((await hyppot.resolveExperiment('checkout', 'vip'))?.variant, 'b');
  assert.equal(calls.length, 2);
});

test('without preload nothing is downloaded until the first resolve', async () => {
  const { calls, fetch } = fakeFetch();
  const hyppot = createHyppot({ ...options, fetch, preload: false });
  await settled();
  assert.equal(calls.length, 0);
  await hyppot.resolveExperiment('checkout', 'u1');
  assert.equal(calls.length, 2);
});

test('a failed preload goes to onError and the first resolve downloads again', async () => {
  let down = true;
  const errors: unknown[] = [];
  const { calls, fetch } = fakeFetch((url) => down ? new Response('down', { status: 503 }) : definitions()(url));
  const hyppot = createHyppot({ ...options, fetch, onError: (e) => errors.push(e) });
  await settled();
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof HyppotError && errors[0].status === 503);
  down = false;
  assert.equal((await hyppot.resolveExperiment('checkout', 'vip'))?.variant, 'b');
  assert.equal(calls.length, 4);
});

test('after clearCache an expired snapshot is not served, the next resolve waits for new definitions', async () => {
  let percentage = 0;
  const { fetch } = fakeFetch((url) => definitions([], [{ ...toggle, audience: { ...toggle.audience, percentage } }])(url));
  const hyppot = createHyppot({ ...options, fetch, cacheLifetime: 0 });
  assert.equal((await hyppot.resolveFeatureToggle('new-search', 'u1')).isEnabled, false);
  percentage = 100;
  hyppot.clearCache();
  assert.equal((await hyppot.resolveFeatureToggle('new-search', 'u1')).isEnabled, true);
});
