import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import { createHyppot, HyppotRetryLaterError, HyppotValidationError, SampleRatioStatus } from '../src';

interface Call { url: string; method?: string; body?: unknown }

function fakeFetch(respond: (url: string) => Response = () => new Response(null, { status: 202 })) {
  const calls: Call[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return respond(String(input));
  };
  return { calls, hyppot: createHyppot({ baseUrl: 'https://hyppot.example.com', apiKey: 'k', preload: false, fetch: fetch as typeof globalThis.fetch }) };
}

const eventDate = new Date('2026-12-22T10:15:00.000Z');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('an impression is posted as ExperimentImpressionModel', async () => {
  const { calls, hyppot } = fakeFetch();
  await hyppot.trackImpression({ experiment: 'checkout', variant: 'b', user: 'u1', eventDate, deduplicationKey: 'd1' });
  assert.deepEqual(calls, [{
    url: 'https://hyppot.example.com/hyppot/track/impression', method: 'POST',
    body: { experiment: 'checkout', variant: 'b', user: 'u1', eventDate: '2026-12-22T10:15:00.000Z', deduplicationKey: 'd1' },
  }]);
});

test('an impression without a date is dated now and has no deduplication key', async () => {
  const { calls, hyppot } = fakeFetch();
  const before = Date.now();
  await hyppot.trackImpression({ experiment: 'checkout', variant: 'b', user: 'u1' });
  const body = calls[0].body as { eventDate: string; deduplicationKey?: string };
  assert.ok(Date.parse(body.eventDate) >= before && Date.parse(body.eventDate) <= Date.now());
  assert.equal('deduplicationKey' in body, false);
});

test('an exposure is an impression of kind featureToggle with the On or Off variant', async () => {
  const { calls, hyppot } = fakeFetch();
  await hyppot.trackFeatureToggleExposure({ featureToggle: 'new-search', isOn: true, user: 'u1', eventDate });
  await hyppot.trackFeatureToggleExposure({ featureToggle: 'new-search', isOn: false, user: 'u2', eventDate, deduplicationKey: 'd2' });
  assert.deepEqual(calls.map((c) => [c.url, c.body]), [
    ['https://hyppot.example.com/hyppot/track/impression',
      { experiment: 'new-search', variant: 'On', user: 'u1', eventDate: '2026-12-22T10:15:00.000Z', kind: 'featureToggle' }],
    ['https://hyppot.example.com/hyppot/track/impression',
      { experiment: 'new-search', variant: 'Off', user: 'u2', eventDate: '2026-12-22T10:15:00.000Z', deduplicationKey: 'd2', kind: 'featureToggle' }],
  ]);
});

test('a conversion is posted with its metrics as variable instances', async () => {
  const { calls, hyppot } = fakeFetch();
  await hyppot.trackConversion({ conversionType: 'purchase', user: 'u1', eventDate, deduplicationKey: 'order-7', metrics: { revenue: 49.9, items: 2 } });
  assert.deepEqual(calls, [{
    url: 'https://hyppot.example.com/hyppot/track/conversion', method: 'POST',
    body: {
      conversionType: { type: 'purchase' }, user: 'u1', eventDate: '2026-12-22T10:15:00.000Z', deduplicationKey: 'order-7',
      metrics: [{ name: 'revenue', value: 49.9 }, { name: 'items', value: 2 }],
    },
  }]);
});

test('a conversion without a deduplication key gets a new one, as Conversion.Create in .NET', async () => {
  const { calls, hyppot } = fakeFetch();
  await hyppot.trackConversion({ conversionType: 'purchase', user: 'u1' });
  await hyppot.trackConversion({ conversionType: 'purchase', user: 'u1' });
  const [first, second] = calls.map((c) => c.body as { deduplicationKey: string; metrics: unknown[] });
  assert.match(first.deduplicationKey, uuid);
  assert.notEqual(first.deduplicationKey, second.deduplicationKey);
  assert.deepEqual(first.metrics, []);
});

test('a refused event rejects with the validation errors', async () => {
  const { hyppot } = fakeFetch(() => Response.json({ errors: { User: ['Required.'] } }, { status: 400 }));
  await assert.rejects(hyppot.trackImpression({ experiment: 'checkout', variant: 'b', user: '' }), HyppotValidationError);
});

test('users are aliased with the date to keep them until', async () => {
  const { calls, hyppot } = fakeFetch(() => new Response(null, { status: 200 }));
  await hyppot.aliasUsers(['anon-1', 'account-1'], new Date('2027-06-01T00:00:00Z'));
  await hyppot.aliasUsers(['anon-2', 'account-2']);
  assert.deepEqual(calls.map((c) => [c.url, c.method, c.body]), [
    ['https://hyppot.example.com/hyppot/userAlias', 'POST', { userIds: ['anon-1', 'account-1'], keepAtLeastUntil: '2027-06-01T00:00:00.000Z' }],
    ['https://hyppot.example.com/hyppot/userAlias', 'POST', { userIds: ['anon-2', 'account-2'] }],
  ]);
});

test('the aliases of a user are read with the user ID escaped', async () => {
  const { calls, hyppot } = fakeFetch(() => Response.json(['account-1']));
  assert.deepEqual(await hyppot.getUserAliases('anon/1 ?'), ['account-1']);
  assert.equal(calls[0].url, 'https://hyppot.example.com/hyppot/userAlias/anon%2F1%20%3F');
});

test('statistics are read from the endpoints Hyppot.Sdk uses, with the phase when given', async () => {
  const sampleRatio = { experiment: 'checkout', phase: 2, status: SampleRatioStatus.Mismatch, variants: [] };
  const { calls, hyppot } = fakeFetch((url) => Response.json(url.includes('sampleRatio') ? sampleRatio : url.includes('availableMetrics') ? ['revenue'] : {}));
  await hyppot.getConversionStatistics('checkout', 'purchase');
  await hyppot.getConversionStatistics('checkout', 'purchase', 2);
  assert.deepEqual(await hyppot.getAvailableMetrics('checkout', 'purchase', 1), ['revenue']);
  await hyppot.getMetricStatistics('checkout', 'purchase', 'net revenue&tax', 3);
  const check = await hyppot.getSampleRatio('checkout', 2);
  assert.equal(check.status, SampleRatioStatus.Mismatch);
  await hyppot.getSampleRatio('checkout');
  const base = 'https://hyppot.example.com/hyppot/statistics';
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [
    ['GET', `${base}/conversions?experiment=checkout&conversionType=purchase`],
    ['GET', `${base}/conversions?experiment=checkout&conversionType=purchase&phase=2`],
    ['GET', `${base}/availableMetrics?experiment=checkout&conversionType=purchase&phase=1`],
    ['GET', `${base}/metric?experiment=checkout&conversionType=purchase&metric=net+revenue%26tax&phase=3`],
    ['GET', `${base}/sampleRatio?experiment=checkout&phase=2`],
    ['GET', `${base}/sampleRatio?experiment=checkout`],
  ]);
});

function refusingFetch(...statuses: { status: number; retryAfter?: string }[]) {
  const waits: number[] = [];
  let calls = 0;
  const fetch = async () => {
    const refusal = statuses[calls++];
    return refusal
      ? new Response('{"error":"Too many requests"}', { status: refusal.status, headers: refusal.retryAfter ? { 'Retry-After': refusal.retryAfter } : {} })
      : new Response(null, { status: 202 });
  };
  const hyppot = createHyppot({ baseUrl: 'https://hyppot.example.com', apiKey: 'k', preload: false, fetch: fetch as typeof globalThis.fetch });
  return { hyppot, waits, calls: () => calls };
}

// Runs the call with timers that fire at once, recording how long each wait was meant to take.
async function withInstantTimers<T>(waits: number[], call: () => Promise<T>, random = 0): Promise<T> {
  const original = globalThis.setTimeout;
  mock.method(Math, 'random', () => random);
  mock.method(globalThis, 'setTimeout', (callback: () => void, ms: number) => {
    waits.push(ms);
    return original(callback, 0);
  });
  try {
    return await call();
  } finally {
    mock.restoreAll();
  }
}

test('an impression refused with 429 is sent again after its Retry-After', async () => {
  const { hyppot, waits, calls } = refusingFetch({ status: 429, retryAfter: '2' });
  await withInstantTimers(waits, () => hyppot.trackImpression({ experiment: 'checkout', variant: 'b', user: 'u1', eventDate }));
  assert.equal(calls(), 2);
  assert.deepEqual(waits, [2000]);
});

test('a conversion refused with 503 waits the longer of Retry-After and the backoff, with up to half again at random', async () => {
  const { hyppot, waits, calls } = refusingFetch({ status: 503 }, { status: 503, retryAfter: '0' });
  await withInstantTimers(waits, () => hyppot.trackConversion({ conversionType: 'purchase', user: 'u1', deduplicationKey: 'order-7' }), 1);
  assert.equal(calls(), 3);
  // Backoff 0.5 s then 1 s, each times 1.5 with the largest random share.
  assert.deepEqual(waits, [750, 1500]);
});

test('a Retry-After given as an HTTP date is waited until that date', async () => {
  const at = new Date(Date.now() + 3_000);
  at.setMilliseconds(0);
  const { hyppot, waits } = refusingFetch({ status: 429, retryAfter: at.toUTCString() });
  await withInstantTimers(waits, () => hyppot.trackImpression({ experiment: 'checkout', variant: 'b', user: 'u1' }));
  assert.equal(waits.length, 1);
  assert.ok(waits[0] > 1_000 && waits[0] <= 3_000, `waited ${waits[0]} ms`);
});

test('tracking still refused after the retries throws HyppotRetryLaterError with the status and Retry-After', async () => {
  const { hyppot, waits, calls } = refusingFetch({ status: 429, retryAfter: '1' }, { status: 429, retryAfter: '1' }, { status: 429, retryAfter: '1' });
  const error = await withInstantTimers(waits, () => hyppot.trackImpression({ experiment: 'checkout', variant: 'b', user: 'u1' }).then(
    () => assert.fail('expected an error'), (e: unknown) => e));
  assert.ok(error instanceof HyppotRetryLaterError);
  assert.equal(error.status, 429);
  assert.equal(error.retryAfter, 1000);
  assert.equal(calls(), 3);
});

test('a Retry-After longer than the longest retry wait throws at once, so the caller is not held up', async () => {
  const { hyppot, waits, calls } = refusingFetch({ status: 503, retryAfter: '30' });
  const error = await withInstantTimers(waits, () => hyppot.trackConversion({ conversionType: 'purchase', user: 'u1' }).then(
    () => assert.fail('expected an error'), (e: unknown) => e));
  assert.ok(error instanceof HyppotRetryLaterError);
  assert.equal(error.retryAfter, 30_000);
  assert.equal(calls(), 1);
  assert.deepEqual(waits, []);
});

test('the retries and the longest retry wait are options', async () => {
  const waits: number[] = [];
  let calls = 0;
  const fetch = async () => (calls++ < 5 ? new Response(null, { status: 503, headers: { 'Retry-After': '30' } }) : new Response(null, { status: 202 }));
  const hyppot = createHyppot({
    baseUrl: 'https://hyppot.example.com', apiKey: 'k', preload: false, fetch: fetch as typeof globalThis.fetch,
    trackingRetries: 5, maxTrackingRetryWait: 30_000,
  });
  await withInstantTimers(waits, () => hyppot.trackImpression({ experiment: 'checkout', variant: 'b', user: 'u1' }));
  assert.equal(calls, 6);
  assert.deepEqual(waits, [30_000, 30_000, 30_000, 30_000, 30_000]);
});

test('other calls refused with 429 throw HyppotRetryLaterError without being sent again', async () => {
  const { hyppot, waits, calls } = refusingFetch({ status: 429, retryAfter: '1' });
  const error = await withInstantTimers(waits, () => hyppot.getUserAliases('u1').then(() => assert.fail('expected an error'), (e: unknown) => e));
  assert.ok(error instanceof HyppotRetryLaterError);
  assert.equal(calls(), 1);
});
