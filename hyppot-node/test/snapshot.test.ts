import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Snapshot } from '../src/client/snapshot';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup(lifetimeMs = 1000) {
  const loads: ReturnType<typeof deferred<string>>[] = [];
  const errors: unknown[] = [];
  let time = 0;
  const snapshot = new Snapshot(() => {
    const load = deferred<string>();
    loads.push(load);
    return load.promise;
  }, lifetimeMs, (e) => errors.push(e), () => time);
  return { snapshot, loads, errors, advance: (ms: number) => { time += ms; } };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('the first reads wait for one download', async () => {
  const { snapshot, loads } = setup();
  const reads = [snapshot.get(), snapshot.get()];
  assert.equal(loads.length, 1);
  loads[0].resolve('v1');
  assert.deepEqual(await Promise.all(reads), ['v1', 'v1']);
});

test('a fresh snapshot is served without a download', async () => {
  const { snapshot, loads, advance } = setup();
  const first = snapshot.get();
  loads[0].resolve('v1');
  await first;
  advance(999);
  assert.equal(await snapshot.get(), 'v1');
  assert.equal(loads.length, 1);
});

test('an expired snapshot is served at once while one refresh runs in the background', async () => {
  const { snapshot, loads, advance } = setup();
  const first = snapshot.get();
  loads[0].resolve('v1');
  await first;
  advance(1000);
  assert.equal(await snapshot.get(), 'v1');
  assert.equal(await snapshot.get(), 'v1');
  assert.equal(loads.length, 2);
  loads[1].resolve('v2');
  await settle();
  assert.equal(await snapshot.get(), 'v2');
  assert.equal(loads.length, 2);
});

test('a failed refresh keeps the last known snapshot, reports the error and retries after a pause', async () => {
  const { snapshot, loads, errors, advance } = setup(60_000);
  const first = snapshot.get();
  loads[0].resolve('v1');
  await first;
  advance(60_000);
  await snapshot.get();
  loads[1].reject(new Error('down'));
  await settle();
  assert.equal(await snapshot.get(), 'v1');
  assert.deepEqual(errors.map((e) => (e as Error).message), ['down']);
  assert.equal(loads.length, 2);
  advance(4_999);
  await snapshot.get();
  assert.equal(loads.length, 2);
  advance(1);
  await snapshot.get();
  assert.equal(loads.length, 3);
});

test('a failed first download fails the read and the next read tries again', async () => {
  const { snapshot, loads, errors } = setup();
  const first = snapshot.get();
  loads[0].reject(new Error('down'));
  await assert.rejects(first, /down/);
  const second = snapshot.get();
  assert.equal(loads.length, 2);
  loads[1].resolve('v1');
  assert.equal(await second, 'v1');
  assert.deepEqual(errors, []);
});

test('a refresh started later wins over a slower one started before it', async () => {
  const { snapshot, loads } = setup();
  const first = snapshot.get();
  loads[0].resolve('v1');
  await first;
  const older = snapshot.refresh();
  const newer = snapshot.refresh();
  loads[2].resolve('v3');
  await newer;
  loads[1].resolve('v2');
  await older;
  assert.equal(await snapshot.get(), 'v3');
});

test('a download started before a failed refresh does not hold back the next one for a whole lifetime', async () => {
  const { snapshot, loads, advance } = setup(60_000);
  const first = snapshot.get();
  loads[0].resolve('v1');
  await first;

  advance(60_000);
  await snapshot.get();
  snapshot.refresh().catch(() => {});
  loads[2].reject(new Error('down'));
  await settle();
  loads[1].resolve('stale');
  await settle();
  assert.equal(await snapshot.get(), 'stale');

  advance(5_000);
  await snapshot.get();
  assert.equal(loads.length, 4);
});

test('after clear the next read waits for a new download', async () => {
  const { snapshot, loads } = setup();
  const first = snapshot.get();
  loads[0].resolve('v1');
  await first;
  snapshot.clear();
  const read = snapshot.get();
  assert.equal(loads.length, 2);
  loads[1].resolve('v2');
  assert.equal(await read, 'v2');
});

test('a download started before clear is not served after it', async () => {
  const { snapshot, loads, advance } = setup();
  const first = snapshot.get();
  loads[0].resolve('v1');
  await first;
  advance(1000);
  assert.equal(await snapshot.get(), 'v1');
  snapshot.clear();
  const read = snapshot.get();
  assert.equal(loads.length, 3);
  loads[1].resolve('old');
  loads[2].resolve('v2');
  assert.equal(await read, 'v2');
  await settle();
  assert.equal(await snapshot.get(), 'v2');
});
