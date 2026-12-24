import assert from 'node:assert/strict';
import { test } from 'node:test';

const bundleUrl = new URL('../dist/index.esm.js', import.meta.url).href;
let importNonce = 0;

class MemoryStorage {
  constructor() {
    this.items = new Map();
  }

  getItem(key) {
    return this.items.has(key) ? this.items.get(key) : null;
  }

  setItem(key, value) {
    this.items.set(key, String(value));
  }

  removeItem(key) {
    this.items.delete(key);
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(predicate, timeoutMs = 2000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('timed out waiting for the queue');
    }
    await delay(10);
  }
}

function storedEvents(storage, key) {
  const raw = storage.getItem(key);
  if (!raw) {
    return [];
  }
  return JSON.parse(raw);
}

function emptyOk() {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => {
      throw new Error('no json');
    },
    text: async () => ''
  };
}

function httpError(status, body, retryAfter) {
  const headers = { 'content-type': 'application/json', 'retry-after': retryAfter ?? null };
  return {
    ok: false,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function conversion(type = 'purchase') {
  return {
    conversionType: { type },
    user: 'user-1',
    eventDate: new Date('2026-01-02T03:04:05.000Z'),
    metrics: [{ name: 'value', value: 1 }]
  };
}

function impression() {
  return {
    experiment: 'exp-1',
    variant: 'A',
    user: 'user-1',
    eventDate: new Date('2026-01-02T03:04:05.000Z')
  };
}

function queuedConversion(id, queuedAt = Date.now()) {
  return {
    id,
    kind: 'conversion',
    queuedAt,
    payload: {
      conversionType: { type: 'purchase' },
      user: 'user-1',
      eventDate: '2026-01-02T03:04:05.000Z',
      metrics: [],
      deduplicationKey: id
    }
  };
}

async function loadSdk() {
  importNonce += 1;
  return import(`${bundleUrl}?case=${importNonce}`);
}

function installBrowser(useWindow) {
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  globalThis.localStorage = local;
  if (!useWindow) {
    delete globalThis.window;
    return { local, session, window: null };
  }

  const windowTarget = new EventTarget();
  windowTarget.sessionStorage = session;
  windowTarget.localStorage = local;
  globalThis.window = windowTarget;
  return { local, session, window: windowTarget };
}

function boot(sdk, env, storageKey, extra) {
  return sdk.configureHyppot((config) => {
    config.baseUrl = 'http://127.0.0.1:8080';
    config.prefix = '/hyppot';
    config.eventQueueStorageKey = storageKey;
    config.experimentRefreshIntervalMs = null;
    if (extra) {
      extra(config);
    }
  });
}

test('TC1 persist then accept', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc1';
  const sdk = await loadSdk();
  let release = () => undefined;
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    return new Promise((resolve) => {
      release = () => resolve(emptyOk());
    });
  };

  const { tracker } = boot(sdk, env, key);
  const pending = tracker.trackConversion(conversion());
  const before = storedEvents(env.local, key);
  assert.equal(before.length, 1);
  assert.equal(before[0].payload.deduplicationKey, before[0].id);
  assert.equal(before[0].payload.eventDate, '2026-01-02T03:04:05.000Z');
  assert.equal(env.session.getItem(key), null);

  release();
  await pending;
  assert.deepEqual(storedEvents(env.local, key), []);
  assert.equal(calls.length, 1);
});

test('TC2 stable retry', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc2';
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) {
      throw new TypeError('offline');
    }
    return Promise.resolve(emptyOk());
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion()));
  const id = storedEvents(env.local, key)[0].id;
  boot(sdk, env, key);
  await until(() => calls.length >= 2);
  assert.equal(calls[1].deduplicationKey, id);
  assert.equal(calls[0].deduplicationKey, id);
  await until(() => storedEvents(env.local, key).length === 0);
});

test('backoff waits while new events arrive', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'backoff';
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) {
      throw new TypeError('offline');
    }
    return Promise.resolve(emptyOk());
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion('first')));
  const afterFailure = calls.length;
  void tracker.trackConversion(conversion('second')).catch(() => undefined);
  await delay(50);
  assert.equal(calls.length, afterFailure);
  await until(() => calls.length >= 3, 2500);
  assert.deepEqual(calls.slice(1, 3).map((call) => call.conversionType.type).sort(), ['first', 'second']);
});

test('online retries the stored event', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'online';
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) {
      throw new TypeError('offline');
    }
    return Promise.resolve(emptyOk());
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackImpression(impression()));
  const id = storedEvents(env.local, key)[0].id;
  env.window.dispatchEvent(new Event('online'));
  await until(() => calls.length >= 2);
  assert.equal(calls[1].deduplicationKey, id);
  await until(() => storedEvents(env.local, key).length === 0);
});

test('pageshow retries the stored event', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'pageshow';
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) {
      throw new TypeError('offline');
    }
    return Promise.resolve(emptyOk());
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion()));
  const id = storedEvents(env.local, key)[0].id;
  env.window.dispatchEvent(new Event('pageshow'));
  await until(() => calls.length >= 2);
  assert.equal(calls[1].deduplicationKey, id);
  await until(() => storedEvents(env.local, key).length === 0);
});

test('TC3 reload', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc3';
  const first = await loadSdk();
  globalThis.fetch = () => new Promise(() => undefined);
  const { tracker } = boot(first, env, key);
  void tracker.trackConversion(conversion()).catch(() => undefined);
  const saved = storedEvents(env.local, key)[0];

  const second = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    return Promise.resolve(emptyOk());
  };
  boot(second, env, key);
  await until(() => calls.length === 1);
  assert.equal(calls[0].deduplicationKey, saved.id);
});

test('TC4 permanent failure', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc4';
  const sdk = await loadSdk();
  let calls = 0;
  globalThis.fetch = () => {
    calls += 1;
    return Promise.resolve(httpError(400, { title: 'bad', errors: { _: ['nope'] } }));
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion()));
  assert.deepEqual(storedEvents(env.local, key), []);
  await delay(50);
  assert.equal(calls, 1);
});

test('TC5 retryable HTTP', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc5';
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) {
      return Promise.resolve(httpError(503, { title: 'unavailable' }));
    }
    return Promise.resolve(emptyOk());
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion()));
  assert.equal(storedEvents(env.local, key).length, 1);
  await until(() => calls.length >= 2, 2500);
  await until(() => storedEvents(env.local, key).length === 0);
});

test('TC6 cap and age', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc6-cap';
  const seeded = [];
  for (let index = 0; index < 101; index += 1) {
    seeded.push(queuedConversion(`id-${index}`));
  }
  env.local.setItem(key, JSON.stringify(seeded));
  const sdk = await loadSdk();
  globalThis.fetch = () => new Promise(() => undefined);
  boot(sdk, env, key, (config) => {
    config.eventQueueMaxEvents = 100;
  });
  assert.equal(storedEvents(env.local, key).length, 100);
  assert.equal(storedEvents(env.local, key)[0].id, 'id-1');

  const ageKey = 'tc6-age';
  env.local.setItem(ageKey, JSON.stringify([queuedConversion('old', Date.now() - 25 * 60 * 60 * 1000)]));
  const ageSdk = await loadSdk();
  let posts = 0;
  globalThis.fetch = () => {
    posts += 1;
    return Promise.resolve(emptyOk());
  };
  boot(ageSdk, env, ageKey, (config) => {
    config.eventQueueMaxAgeMs = 24 * 60 * 60 * 1000;
  });
  await delay(30);
  assert.equal(posts, 0);
  assert.deepEqual(storedEvents(env.local, ageKey), []);
});

test('TC7 stored event is sent on the next configure', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc7';
  env.local.setItem(key, JSON.stringify([queuedConversion('stub-1')]));
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    return Promise.resolve(emptyOk());
  };
  boot(sdk, env, key);
  await until(() => calls.length === 1);
  assert.equal(calls[0].deduplicationKey, 'stub-1');
  assert.equal(calls[0].conversionType.type, 'purchase');
});

test('TC9 second configure uses its own prefix', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc9';
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return Promise.resolve(emptyOk());
  };
  boot(sdk, env, key, (config) => {
    config.prefix = '/first';
  });
  const second = boot(sdk, env, key, (config) => {
    config.prefix = '/second';
  });
  await second.tracker.trackImpression(impression());
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/second\/track\/impression$/);
});

test('TC10 promise', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc10';
  const sdk = await loadSdk();
  let fail = true;
  globalThis.fetch = () => {
    if (fail) {
      throw new TypeError('offline');
    }
    return Promise.resolve(emptyOk());
  };
  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion()), /offline/);
  assert.equal(storedEvents(env.local, key).length, 1);
  fail = false;
  await until(() => storedEvents(env.local, key).length === 0, 2500);
});

test('TC11 no window', { concurrency: false }, async () => {
  installBrowser(false);
  const sdk = await loadSdk();
  const configured = sdk.configureHyppot((config) => {
    config.baseUrl = 'http://127.0.0.1:8080';
    config.prefix = '/hyppot';
    config.eventQueueStorageKey = 'tc11';
    config.experimentRefreshIntervalMs = null;
  });
  assert.equal(typeof configured.tracker.trackConversion, 'function');
  assert.equal(globalThis.window, undefined);
});

test('TC12 automatic impression', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'tc12';
  const sdk = await loadSdk();
  const experiments = [{ rollout: 'exp-1', variant: 'A', isActiveFeature: false, variables: [] }];
  const assignment = `${btoa(JSON.stringify(experiments))}.${btoa(JSON.stringify([]))}`;
  const calls = [];
  globalThis.fetch = (url, init) => {
    const href = String(url);
    if (href.includes('userId=')) {
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => 'text/plain' },
        text: async () => assignment,
        json: async () => {
          throw new Error('plain');
        }
      });
    }
    calls.push({ url: href, body: JSON.parse(init.body) });
    return Promise.resolve(emptyOk());
  };

  const { resolver } = boot(sdk, env, key);
  await resolver.initialize('user-1');
  const variant = resolver.resolveExperiment('exp-1');
  assert.equal(variant.variant, 'A');
  await until(() => calls.length === 1);
  assert.match(calls[0].url, /\/track\/impression$/);
  assert.equal(calls[0].body.experiment, 'exp-1');
  assert.equal(calls[0].body.variant, 'A');
  assert.equal(calls[0].body.user, 'user-1');
  await until(() => storedEvents(env.local, key).length === 0);
});

test('assignment cache survives reload', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'assignment-reload';
  const statusKey = 'Hyppot_Ex_reload';
  const experiments = [{
    rollout: 'exp-1',
    variant: 'A',
    isActiveFeature: false,
    variables: [{ name: 'color', value: 'blue' }]
  }];
  const toggles = [{
    rollout: 'flag-1',
    variant: 'On',
    isActiveFeature: true,
    variables: []
  }];
  const assignment = `${btoa(JSON.stringify(experiments))}.${btoa(JSON.stringify(toggles))}`;
  let assignmentGets = 0;
  globalThis.fetch = (url) => {
    const href = String(url);
    if (href.includes('userId=')) {
      assignmentGets += 1;
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => 'text/plain' },
        text: async () => assignment,
        json: async () => {
          throw new Error('plain');
        }
      });
    }
    return Promise.resolve(emptyOk());
  };

  const configure = (sdk) => boot(sdk, env, key, (config) => {
    config.experimentStatusKey = statusKey;
    config.autoTrackImpressions = false;
  });

  const first = await loadSdk();
  const { resolver } = configure(first);
  await resolver.initialize('user-1');
  assert.equal(resolver.resolveExperiment('exp-1').variant, 'A');
  assert.equal(resolver.resolveExperiment('exp-1').getVariableValue('color'), 'blue');
  assert.equal(resolver.resolveFeatureToggle('flag-1').variant, 'On');
  assert.equal(resolver.resolveFeatureToggle('flag-1').isEnabled, true);
  assert.equal(assignmentGets, 1);
  const stored = env.session.getItem(statusKey);
  const [storedUser, attributesHash, ...storedAssignment] = stored.split('.');
  assert.equal(storedUser, btoa('user-1'));
  assert.match(attributesHash, /^[0-9a-f]+$/);
  assert.equal(storedAssignment.join('.'), assignment);

  const second = await loadSdk();
  const reloaded = configure(second);
  await reloaded.resolver.initialize('user-1');
  assert.equal(assignmentGets, 1);
  assert.equal(reloaded.resolver.resolveExperiment('exp-1').variant, 'A');
  assert.equal(reloaded.resolver.resolveExperiment('exp-1').getVariableValue('color'), 'blue');
  assert.equal(reloaded.resolver.resolveFeatureToggle('flag-1').variant, 'On');
  assert.equal(reloaded.resolver.resolveFeatureToggle('flag-1').isEnabled, true);

  await reloaded.resolver.initialize('user-2');
  assert.equal(assignmentGets, 2);
  assert.equal(env.session.getItem(statusKey).startsWith(`${btoa('user-2')}.`), true);
});

// ---- Edge cases: an event must not be lost and must not block other events ----

function assignmentResponse(experiments) {
  const assignment = `${btoa(JSON.stringify(experiments))}.${btoa(JSON.stringify([]))}`;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/plain' },
    text: async () => assignment,
    json: async () => {
      throw new Error('plain');
    }
  };
}

test('another tab does not erase a pending event from storage', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'two-tabs';
  const tabA = await loadSdk();
  const tabB = await loadSdk();
  let offlineForA = true;
  globalThis.fetch = (_url, init) => {
    const body = JSON.parse(init.body);
    if (offlineForA && body.conversionType.type === 'from-a') {
      return Promise.reject(new TypeError('offline'));
    }
    return Promise.resolve(emptyOk());
  };

  const a = boot(tabA, env, key);
  const b = boot(tabB, env, key);
  await assert.rejects(a.tracker.trackConversion(conversion('from-a')));
  await b.tracker.trackConversion(conversion('from-b'));

  const stored = storedEvents(env.local, key);
  assert.deepEqual(stored.map((event) => event.payload.conversionType.type), ['from-a']);

  // Tab A is closed. The next page in the same browser sends its event.
  const calls = [];
  offlineForA = false;
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    return Promise.resolve(emptyOk());
  };
  const tabC = await loadSdk();
  boot(tabC, env, key);
  await until(() => calls.some((body) => body.conversionType.type === 'from-a'));
  await until(() => storedEvents(env.local, key).length === 0, 3000);
});

test('an event the server keeps failing does not block the next ones', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'poison';
  const sdk = await loadSdk();
  let poisonFails = true;
  globalThis.fetch = (_url, init) => {
    const body = JSON.parse(init.body);
    if (poisonFails && body.conversionType.type === 'poison') {
      return Promise.resolve(httpError(500, { title: 'boom' }));
    }
    return Promise.resolve(emptyOk());
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion('poison')));
  const delivered = tracker.trackConversion(conversion('good'));
  await Promise.race([
    delivered,
    delay(2500).then(() => {
      throw new Error('good event is stuck behind the failing one');
    })
  ]);
  assert.deepEqual(storedEvents(env.local, key).map((event) => event.payload.conversionType.type), ['poison']);

  poisonFails = false;
  env.window.dispatchEvent(new Event('online'));
  await until(() => storedEvents(env.local, key).length === 0);
});

test('repeated impressions do not push a conversion out of the queue', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'impression-flood';
  const sdk = await loadSdk();
  let offline = true;
  globalThis.fetch = () => (offline ? Promise.reject(new TypeError('offline')) : Promise.resolve(emptyOk()));

  const { tracker } = boot(sdk, env, key);
  void tracker.trackConversion(conversion('purchase')).catch(() => undefined);
  const start = Date.parse('2026-01-02T03:00:00.000Z');
  for (let index = 0; index < 600; index += 1) {
    void tracker.trackImpression({ ...impression(), eventDate: new Date(start + index * 1000) }).catch(() => undefined);
  }

  const stored = storedEvents(env.local, key);
  assert.equal(stored.filter((event) => event.kind === 'conversion').length, 1);
  const impressions = stored.filter((event) => event.kind === 'impression');
  assert.equal(impressions.length, 1);
  assert.equal(impressions[0].payload.eventDate, new Date(start).toISOString());

  offline = false;
  env.window.dispatchEvent(new Event('online'));
  await until(() => storedEvents(env.local, key).length === 0);
});

test('over the cap, impressions are dropped before conversions', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'cap-priority';
  const seeded = [
    queuedConversion('c-1', Date.now() - 7000),
    { ...queuedConversion('i-1', Date.now() - 6000), kind: 'impression', payload: { experiment: 'e1', variant: 'A', user: 'user-1', eventDate: '2026-01-02T03:04:05.000Z', deduplicationKey: 'i-1' } },
    { ...queuedConversion('i-2', Date.now() - 5000), kind: 'impression', payload: { experiment: 'e2', variant: 'A', user: 'user-1', eventDate: '2026-01-02T03:04:05.000Z', deduplicationKey: 'i-2' } },
    queuedConversion('c-2', Date.now() - 4000),
    { ...queuedConversion('i-3', Date.now() - 3000), kind: 'impression', payload: { experiment: 'e3', variant: 'A', user: 'user-1', eventDate: '2026-01-02T03:04:05.000Z', deduplicationKey: 'i-3' } },
    queuedConversion('c-3', Date.now() - 2000)
  ];
  env.local.setItem(key, JSON.stringify(seeded));
  const sdk = await loadSdk();
  globalThis.fetch = () => new Promise(() => undefined);
  boot(sdk, env, key, (config) => {
    config.eventQueueMaxEvents = 4;
  });
  const ids = storedEvents(env.local, key).map((event) => event.id).sort();
  assert.deepEqual(ids, ['c-1', 'c-2', 'c-3', 'i-3']);
});

test('a request that never answers times out and the queue moves on', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'hung';
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ type: body.conversionType.type, keepalive: init.keepalive });
    if (body.conversionType.type === 'stuck' && calls.filter((call) => call.type === 'stuck').length === 1) {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    return Promise.resolve(emptyOk());
  };

  const { tracker } = boot(sdk, env, key, (config) => {
    config.trackingRequestTimeoutMs = 100;
  });
  const stuck = tracker.trackConversion(conversion('stuck'));
  const next = tracker.trackConversion(conversion('next'));
  await assert.rejects(stuck);
  await next;
  await until(() => storedEvents(env.local, key).length === 0, 3000);
  assert.ok(calls.every((call) => call.keepalive === true));
});

test('leaving the page sends every waiting event at once with keepalive', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'pagehide';
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push({ type: JSON.parse(init.body).conversionType.type, keepalive: init.keepalive });
    if (calls.length === 1) {
      return Promise.reject(new TypeError('offline'));
    }
    return Promise.resolve(emptyOk());
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion('first')));
  void tracker.trackConversion(conversion('clicked-before-leaving')).catch(() => undefined);
  await delay(20);
  assert.equal(calls.length, 1);

  env.window.dispatchEvent(new Event('pagehide'));
  await delay(20);
  const sent = calls.slice(1).map((call) => call.type).sort();
  assert.deepEqual(sent, ['clicked-before-leaving', 'first']);
  assert.ok(calls.slice(1).every((call) => call.keepalive === true));
  await until(() => storedEvents(env.local, key).length === 0);
});

test('a failed automatic impression does not raise an unhandled rejection', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'auto-impression-offline';
  const sdk = await loadSdk();
  let unhandled = 0;
  const onUnhandled = () => {
    unhandled += 1;
  };
  process.on('unhandledRejection', onUnhandled);
  let offline = true;
  globalThis.fetch = (url) => {
    if (String(url).includes('userId=')) {
      return Promise.resolve(assignmentResponse([{ rollout: 'exp-1', variant: 'A', isActiveFeature: false, variables: [] }]));
    }
    return offline ? Promise.reject(new TypeError('offline')) : Promise.resolve(emptyOk());
  };

  try {
    const { resolver } = boot(sdk, env, key, (config) => {
      config.experimentStatusKey = 'Hyppot_Ex_auto_offline';
    });
    await resolver.initialize('user-1');
    resolver.resolveExperiment('exp-1');
    await delay(50);
    assert.equal(unhandled, 0);
    assert.equal(storedEvents(env.local, key).length, 1);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }

  offline = false;
  env.window.dispatchEvent(new Event('online'));
  await until(() => storedEvents(env.local, key).length === 0);
});

test('one failed localStorage write does not stop later writes', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'quota-once';
  const sdk = await loadSdk();
  globalThis.fetch = () => new Promise(() => undefined);
  const { tracker } = boot(sdk, env, key);

  const realSetItem = env.local.setItem.bind(env.local);
  let failNext = true;
  env.local.setItem = (k, v) => {
    if (failNext && k === key) {
      failNext = false;
      throw new DOMException('full', 'QuotaExceededError');
    }
    realSetItem(k, v);
  };

  void tracker.trackConversion(conversion('a')).catch(() => undefined);
  void tracker.trackConversion(conversion('b')).catch(() => undefined);
  const types = storedEvents(env.local, key).map((event) => event.payload.conversionType.type).sort();
  assert.deepEqual(types, ['a', 'b']);
});

test('a 2xx with a body that is not JSON counts as delivered', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'bad-json';
  const sdk = await loadSdk();
  let calls = 0;
  globalThis.fetch = () => {
    calls += 1;
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
      text: async () => '<html>'
    });
  };

  const { tracker } = boot(sdk, env, key);
  await tracker.trackConversion(conversion());
  await delay(50);
  assert.equal(calls, 1);
  assert.deepEqual(storedEvents(env.local, key), []);
});

test('default limits keep a week of events', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'default-age';
  env.local.setItem(key, JSON.stringify([queuedConversion('two-days-old', Date.now() - 48 * 60 * 60 * 1000)]));
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body));
    return Promise.resolve(emptyOk());
  };
  boot(sdk, env, key);
  await until(() => calls.length === 1);
  assert.equal(calls[0].deduplicationKey, 'two-days-old');
});

test('pagehide followed by visibilitychange sends a waiting event once', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const doc = new EventTarget();
  doc.visibilityState = 'visible';
  globalThis.document = doc;
  const key = 'hide-once';
  const sdk = await loadSdk();
  const calls = [];
  let offline = true;
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body).deduplicationKey);
    if (offline) {
      return Promise.reject(new TypeError('offline'));
    }
    // The page is going away: the browser rejects the promise but still delivers the request.
    return Promise.reject(new TypeError('Failed to fetch'));
  };

  try {
    const { tracker } = boot(sdk, env, key);
    await assert.rejects(tracker.trackConversion(conversion()));
    offline = false;
    env.window.dispatchEvent(new Event('pagehide'));
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    await delay(30);
    assert.equal(calls.length, 2);

    // Shown again (back/forward cache): the event is still stored and is sent again.
    globalThis.fetch = (_url, init) => {
      calls.push(JSON.parse(init.body).deduplicationKey);
      return Promise.resolve(emptyOk());
    };
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    env.window.dispatchEvent(new Event('pageshow'));
    await until(() => storedEvents(env.local, key).length === 0);
    assert.equal(new Set(calls).size, 1);
  } finally {
    delete globalThis.document;
  }
});

test('a toggle exposure is not merged into an impression of an experiment with the same ID', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'kind-coalesce';
  const sdk = await loadSdk();
  const sent = [];
  globalThis.fetch = (url, init) => {
    if (String(url).includes('/track/impression')) {
      sent.push(JSON.parse(init.body));
    }
    return Promise.resolve(emptyOk());
  };
  const { tracker } = boot(sdk, env, key);
  await Promise.all([
    tracker.trackImpression(impression()),
    tracker.trackImpression({ ...impression(), kind: 'featureToggle' })
  ]);
  assert.deepEqual(sent.map(x => x.kind ?? 'experiment').sort(), ['experiment', 'featureToggle']);
});

test('an impression delivered a moment ago is not sent again', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'delivered-impression';
  const sdk = await loadSdk();
  const sent = [];
  globalThis.fetch = (url, init) => {
    if (String(url).includes('/track/impression')) {
      sent.push(JSON.parse(init.body));
    }
    return Promise.resolve(emptyOk());
  };
  const { tracker } = boot(sdk, env, key);
  const start = Date.parse('2026-01-02T03:00:00.000Z');
  const at = (minutes, extra = {}) => ({ ...impression(), kind: 'featureToggle', eventDate: new Date(start + minutes * 60_000), ...extra });

  await tracker.trackImpression(at(0));
  await tracker.trackImpression(at(1));
  await tracker.trackImpression(at(29));
  assert.equal(sent.length, 1, 'repeats within the window are not sent');

  await tracker.trackImpression(at(2, { variant: 'B' }));
  await tracker.trackImpression(at(3, { user: 'user-2' }));
  await tracker.trackImpression(at(4, { kind: undefined }));
  await tracker.trackImpression(at(5, { deduplicationKey: 'page-1' }));
  await tracker.trackImpression(at(6, { deduplicationKey: 'page-1' }));
  assert.equal(sent.length, 6, 'another variant, user or kind, and impressions with a deduplication key are sent');

  await tracker.trackImpression(at(31));
  assert.equal(sent.length, 7, 'a repeat after the window is sent');
  assert.equal(sent[6].eventDate, new Date(start + 31 * 60_000).toISOString());
});

test('an impression delivered before another variant is still not sent again', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'delivered-a-b-a';
  const sdk = await loadSdk();
  const sent = [];
  globalThis.fetch = (url, init) => {
    if (String(url).includes('/track/impression')) {
      sent.push(JSON.parse(init.body));
    }
    return Promise.resolve(emptyOk());
  };
  const { tracker } = boot(sdk, env, key);
  const start = Date.parse('2026-01-02T03:00:00.000Z');
  const at = (minutes, variant) => ({ ...impression(), variant, eventDate: new Date(start + minutes * 60_000) });

  await tracker.trackImpression(at(0, 'A'));
  await tracker.trackImpression(at(1, 'B'));
  await tracker.trackImpression(at(2, 'A'));
  await tracker.trackImpression(at(3, 'B'));
  assert.deepEqual(sent.map(x => x.variant), ['A', 'B']);
});

test('the page remembers at most 1000 delivered impressions, forgetting the oldest', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'delivered-limit';
  const sdk = await loadSdk();
  const sent = [];
  globalThis.fetch = (url, init) => {
    if (String(url).includes('/track/impression')) {
      sent.push(JSON.parse(init.body));
    }
    return Promise.resolve(emptyOk());
  };
  const { tracker } = boot(sdk, env, key);
  const of = (n) => ({ ...impression(), user: `user-${n}` });

  for (let n = 0; n <= 1000; n++) {
    await tracker.trackImpression(of(n));
  }
  assert.equal(sent.length, 1001);

  await tracker.trackImpression(of(1000));
  await tracker.trackImpression(of(1));
  assert.equal(sent.length, 1001, 'the 1000 newest are remembered');

  await tracker.trackImpression(of(0));
  assert.equal(sent.length, 1002, 'the oldest one was forgotten and is sent again');
  assert.equal(sent[1001].user, 'user-0');
});

test('a 429 with Retry-After waits that long before sending again and keeps the event', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'retry-after';
  const sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push({ at: Date.now(), body: JSON.parse(init.body) });
    if (calls.length === 1) {
      return Promise.resolve(httpError(429, { error: 'Too many requests.' }, '2'));
    }
    return Promise.resolve(emptyOk());
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion()), (error) => error.status === 429 && error.retryAfterMs === 2000);
  assert.equal(storedEvents(env.local, key).length, 1);
  await delay(1700);
  assert.equal(calls.length, 1, 'the backoff alone would have sent it by now');
  await until(() => calls.length >= 2, 2000);
  const waited = calls[1].at - calls[0].at;
  assert.ok(waited >= 2000 && waited <= 3100, `waited ${waited} ms`);
  assert.equal(calls[1].body.deduplicationKey, calls[0].body.deduplicationKey);
  await until(() => storedEvents(env.local, key).length === 0);
});

test('the wait of a 503 holds back the next page and leaving the page', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'retry-after-pages';
  let sdk = await loadSdk();
  const calls = [];
  globalThis.fetch = (_url, init) => {
    calls.push(JSON.parse(init.body).conversionType.type);
    if (calls.length === 1) {
      return Promise.resolve(httpError(503, { error: 'The tracking queue is full.' }, '2'));
    }
    return Promise.resolve(emptyOk());
  };

  const first = boot(sdk, env, key);
  await assert.rejects(first.tracker.trackConversion(conversion('first')));
  env.window.dispatchEvent(new Event('pagehide'));
  await delay(20);
  assert.equal(calls.length, 1);

  sdk = await loadSdk();
  const next = boot(sdk, env, key);
  void next.tracker.trackConversion(conversion('on-the-next-page')).catch(() => undefined);
  env.window.dispatchEvent(new Event('online'));
  await delay(50);
  assert.deepEqual(calls, ['first']);
  assert.deepEqual(storedEvents(env.local, key).map((event) => event.payload.conversionType.type).sort(), ['first', 'on-the-next-page']);
});

test('a wait another tab starts after this one planned its retry holds this one too', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'retry-after-other-tab';
  const sdk = await loadSdk();
  const calls = [];
  // Queues left by the tests before can send through this fetch too.
  globalThis.fetch = (_url, init) => {
    if (JSON.parse(init.body).conversionType?.type !== 'other-tab') return Promise.resolve(emptyOk());
    calls.push(Date.now());
    return Promise.resolve(calls.length === 1 ? httpError(500, { error: 'Failed.' }) : emptyOk());
  };

  const { tracker } = boot(sdk, env, key);
  await assert.rejects(tracker.trackConversion(conversion('other-tab')));
  env.local.setItem(key + '_RetryAt', String(Date.now() + 2500));
  await delay(1800);
  assert.equal(calls.length, 1, 'the backoff of this tab alone would have sent it by now');
  await until(() => calls.length >= 2, 2000);
  assert.ok(calls[1] - calls[0] >= 2500, `waited ${calls[1] - calls[0]} ms`);
});

test('a Retry-After too long for a timer does not send at once', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const key = 'retry-after-huge';
  const sdk = await loadSdk();
  let calls = 0;
  globalThis.fetch = (_url, init) => {
    if (JSON.parse(init.body).conversionType?.type !== 'huge-wait') return Promise.resolve(emptyOk());
    calls++;
    return Promise.resolve(httpError(429, { error: 'Too many requests.' }, '99999999'));
  };

  // The capped wait of an hour must not keep the test process alive.
  const setTimer = globalThis.setTimeout;
  globalThis.setTimeout = (callback, ms) => (ms > 60_000 ? setTimer(callback, ms).unref() : setTimer(callback, ms));
  try {
    const { tracker } = boot(sdk, env, key);
    await assert.rejects(tracker.trackConversion(conversion('huge-wait')));
    await delay(200);
  } finally {
    globalThis.setTimeout = setTimer;
  }
  assert.equal(calls, 1);
  assert.equal(storedEvents(env.local, key).length, 1);
});

for (const [name, ahead] of [['far past any timer', 9e15], ['past the longest wait the queue sets', 2 * 60 * 60 * 1000]]) {
  test(`a stored wait ${name} is a broken value and does not hold the events`, { concurrency: false }, async () => {
    const env = installBrowser(true);
    const key = 'retry-at-broken';
    const sdk = await loadSdk();
    let calls = 0;
    globalThis.fetch = (_url, init) => {
      if (JSON.parse(init.body).conversionType?.type !== 'stored-broken-wait') return Promise.resolve(emptyOk());
      calls++;
      return Promise.resolve(emptyOk());
    };
    env.local.setItem(key + '_RetryAt', String(Date.now() + ahead));

    const setTimer = globalThis.setTimeout;
    let longTimers = 0;
    globalThis.setTimeout = (callback, ms) => {
      if (ms <= 60_000) return setTimer(callback, ms);
      longTimers++;
      return setTimer(callback, ms).unref();
    };
    try {
      const { tracker } = boot(sdk, env, key);
      tracker.trackConversion(conversion('stored-broken-wait')).catch(() => {});
      await delay(200);
    } finally {
      globalThis.setTimeout = setTimer;
    }
    assert.equal(calls, 1);
    assert.equal(longTimers, 0);
  });
}

test('environment goes as a query parameter on every request', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const sdk = await loadSdk();
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return String(url).includes('/track/')
      ? emptyOk()
      : { ok: true, status: 200, headers: { get: () => null }, text: async () => `${btoa('[]')}.${btoa('[]')}` };
  };

  const { resolver, tracker } = boot(sdk, env, 'env-query', (config) => { config.environment = 'staging'; });
  await resolver.initialize('user a');
  await resolver.setAttributes({ plan: 'pro' });
  await tracker.trackConversion(conversion());

  assert.deepEqual(urls, [
    'http://127.0.0.1:8080/hyppot/?userId=user%20a&environment=staging',
    'http://127.0.0.1:8080/hyppot/?environment=staging',
    'http://127.0.0.1:8080/hyppot/track/conversion?environment=staging'
  ]);
});

test('no environment adds no query parameter', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const sdk = await loadSdk();
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return emptyOk();
  };

  const { tracker } = boot(sdk, env, 'env-none');
  await tracker.trackConversion(conversion());

  assert.deepEqual(urls, ['http://127.0.0.1:8080/hyppot/track/conversion']);
});

test('assignments stored for another environment are not reused', { concurrency: false }, async () => {
  const env = installBrowser(true);
  const sdk = await loadSdk();
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches += 1;
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => `${btoa('[]')}.${btoa('[]')}` };
  };

  await boot(sdk, env, 'env-cache-1', (config) => { config.environment = 'staging'; }).resolver.initialize('user-1');
  const fresh = await loadSdk();
  await boot(fresh, env, 'env-cache-2').resolver.initialize('user-1');
  await boot(await loadSdk(), env, 'env-cache-3', (config) => { config.environment = 'staging'; }).resolver.initialize('user-1');

  assert.equal(fetches, 3);
});

test('events queued in one environment are sent only to it', { concurrency: false }, async () => {
  const env = installBrowser(true);
  env.local.setItem('env-queue', JSON.stringify([queuedConversion('default-1')]));
  const sent = [];
  globalThis.fetch = (url, init) => {
    sent.push(`${JSON.parse(init.body).deduplicationKey} ${url}`);
    return Promise.resolve(emptyOk());
  };

  boot(await loadSdk(), env, 'env-queue', (config) => { config.environment = 'staging'; });
  await delay(30);
  assert.deepEqual(sent, []);

  boot(await loadSdk(), env, 'env-queue');
  await delay(30);
  assert.deepEqual(sent, ['default-1 http://127.0.0.1:8080/hyppot/track/conversion']);
});
