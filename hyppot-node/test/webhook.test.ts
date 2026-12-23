import { strict as assert } from 'node:assert';
import { createHmac, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { createServer, Server } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import { createHyppot, verifyWebhookSignature, WebhookHandler } from '../src';
import { createWebhookHandler } from '../src/client/webhook';

const secret = 'whsec_test';
// Reference from Python: hmac.new(b'whsec_test', b'1766400000.' + body, hashlib.sha256).hexdigest()
const referenceBody = '{"id":"0d6c5f9a-3c1e-4b8e-9a51-2f7d1c0b6e42","type":"feature_toggle.killed"}';
const referenceSignature = '9fd2b43098001f3290af2fca51b81172d68a644cab7af3d94cce0fd59b9c4ff2';
const referenceTime = 1766400000_000;

const sign = (body: string, at = Date.now(), key = secret) => {
  const t = Math.floor(at / 1000);
  return `t=${t},v1=${createHmac('sha256', key).update(`${t}.${body}`).digest('hex')}`;
};
const event = (type: string, id = randomUUID()) =>
  JSON.stringify({ id, type, version: 1, occurredAt: new Date().toISOString(), data: {} });

test('the signature matches HMAC-SHA256 of t.body computed independently', () => {
  const header = `t=1766400000,v1=${referenceSignature}`;
  assert.equal(verifyWebhookSignature(header, referenceBody, secret, { now: referenceTime }), true);
  assert.equal(verifyWebhookSignature(header, referenceBody, 'whsec_other', { now: referenceTime }), false);
  assert.equal(verifyWebhookSignature(header, referenceBody + ' ', secret, { now: referenceTime }), false);
});

test('a signature from the secret before rotation is accepted next to the current one', () => {
  const header = `t=1766400000,v1=${'00'.repeat(32)}, v1=${referenceSignature}`;
  assert.equal(verifyWebhookSignature(header, referenceBody, secret, { now: referenceTime }), true);
});

test('a signature older or newer than the tolerance is refused', () => {
  const header = `t=1766400000,v1=${referenceSignature}`;
  assert.equal(verifyWebhookSignature(header, referenceBody, secret, { now: referenceTime + 300_000 }), true);
  assert.equal(verifyWebhookSignature(header, referenceBody, secret, { now: referenceTime + 301_000 }), false);
  assert.equal(verifyWebhookSignature(header, referenceBody, secret, { now: referenceTime - 301_000 }), false);
  assert.equal(verifyWebhookSignature(header, referenceBody, secret, { now: referenceTime + 301_000, tolerance: 600_000 }), true);
});

for (const header of [undefined, '', 't=1766400000', `v1=${referenceSignature}`, `t=abc,v1=${referenceSignature}`,
  `t=-1766400000,v1=${referenceSignature}`, `t=99999999999999999999,v1=${referenceSignature}`, 't=1766400000,v1=zz',
  't=1766400000,v1=abc', `t=1766400000,v1=${referenceSignature.slice(2)}`]) {
  test(`a malformed header is refused: ${JSON.stringify(header)}`, () => {
    assert.equal(verifyWebhookSignature(header, referenceBody, secret, { now: referenceTime }), false);
  });
}

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function withServer(handler: WebhookHandler, run: (url: string) => Promise<void>, app?: express.Express) {
  const server = app ? createServer(app) : createServer((req, res) => void handler(req, res));
  const url = await listen(server);
  try {
    await run(url);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const post = (url: string, body: string, headers: Record<string, string> = { 'X-Hyppot-Signature': sign(body) }) =>
  fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json', ...headers } });

function counting() {
  const state = { refreshes: 0, errors: [] as unknown[] };
  const handler = createWebhookHandler(secret, async () => { state.refreshes++; }, (error) => state.errors.push(error));
  return { state, handler };
}

test('a signed change refreshes once; a repeated delivery is acknowledged without a refresh', async () => {
  const { state, handler } = counting();
  await withServer(handler, async (url) => {
    const body = event('feature_toggle.killed');
    assert.equal((await post(url, body)).status, 204);
    assert.equal((await post(url, body)).status, 204);
    assert.equal(state.refreshes, 1);
    assert.equal((await post(url, event('experiment.updated'))).status, 204);
    assert.equal(state.refreshes, 2);
  });
});

test('a test delivery is acknowledged without a refresh', async () => {
  const { state, handler } = counting();
  await withServer(handler, async (url) => {
    assert.equal((await post(url, event('webhook.test'))).status, 204);
    assert.equal(state.refreshes, 0);
  });
});

test('a wrong, stale or missing signature is refused with 401 and refreshes nothing', async () => {
  const { state, handler } = counting();
  await withServer(handler, async (url) => {
    const body = event('feature_toggle.killed');
    assert.equal((await post(url, body, { 'X-Hyppot-Signature': sign(body, Date.now(), 'whsec_other') })).status, 401);
    assert.equal((await post(url, body, { 'X-Hyppot-Signature': sign(body, Date.now() - 10 * 60_000) })).status, 401);
    assert.equal((await post(url, body, {})).status, 401);
    assert.equal(state.refreshes, 0);
  });
});

test('a signed body that is not an event is refused with 400', async () => {
  const { state, handler } = counting();
  await withServer(handler, async (url) => {
    for (const body of ['not json', '{"type":"feature_toggle.killed"}', '{"id":"x","type":"feature_toggle.killed"}', 'null']) {
      assert.equal((await post(url, body)).status, 400, body);
    }
    assert.equal(state.refreshes, 0);
  });
});

test('a body over 1 MB is refused with 413; another method with 405', async () => {
  const { handler } = counting();
  await withServer(handler, async (url) => {
    assert.equal((await post(url, 'x'.repeat(1024 * 1024 + 1))).status, 413);
    assert.equal((await fetch(url)).status, 405);
  });
});

test('a failed refresh is reported to onError and the delivery is still acknowledged', async () => {
  const errors: unknown[] = [];
  const handler = createWebhookHandler(secret, async () => { throw new Error('down'); }, (error) => errors.push(error));
  await withServer(handler, async (url) => {
    assert.equal((await post(url, event('feature_toggle.killed'))).status, 204);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((errors[0] as Error).message, 'down');
  });
});

test('express.raw before the handler keeps the body as received', async () => {
  const { state, handler } = counting();
  const app = express();
  app.post('/hyppot-webhook', express.raw({ type: 'application/json' }), handler);
  await withServer(handler, async (url) => {
    assert.equal((await post(`${url}/hyppot-webhook`, event('feature_toggle.killed'))).status, 204);
    assert.equal(state.refreshes, 1);
  }, app);
});

test('express.json before the handler is reported, since the signature needs the raw body', async () => {
  const { state, handler } = counting();
  const app = express();
  app.post('/hyppot-webhook', express.json(), handler);
  await withServer(handler, async (url) => {
    assert.equal((await post(`${url}/hyppot-webhook`, event('feature_toggle.killed'))).status, 500);
    assert.match(String(state.errors[0]), /express\.raw/);
    assert.equal(state.refreshes, 0);
  }, app);
});

test('a killed toggle is off at the next resolve after the webhook, before the cache lifetime ends', async () => {
  let percentage = 100;
  const fetchDefinitions = (async (input: string | URL | Request) => {
    const body = String(input).endsWith('/featureToggle')
      ? [{ id: 'new-search', offConfiguration: [], onConfiguration: [], trackedConversions: [],
        audience: { percentage, includeList: [], excludeList: [], conditions: [] } }]
      : [];
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const hyppot = createHyppot({ baseUrl: 'https://hyppot.example.com', apiKey: 'k', cacheLifetime: 3600_000, fetch: fetchDefinitions });
  assert.equal((await hyppot.resolveFeatureToggle('new-search', 'u1')).isEnabled, true);

  percentage = 0;
  await withServer(hyppot.webhookHandler({ secret }), async (url) => {
    assert.equal((await post(url, event('feature_toggle.killed'))).status, 204);
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await hyppot.resolveFeatureToggle('new-search', 'u1')).isEnabled, false);
});

test('webhookHandler needs a secret', () => {
  const hyppot = createHyppot({ baseUrl: 'https://hyppot.example.com', apiKey: 'k', preload: false });
  assert.throws(() => hyppot.webhookHandler({ secret: '' }), /secret/);
});
