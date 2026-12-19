import { SessionStorageRolloutStatusAccessor } from "./SessionStorageRolloutStatusAccessor";
import { UserAttributes } from "./UserAttributes";

const storageKey = "Hyppot_Ex";
const userA = "user-a";
const userB = "user-b";

const experiments = [{ rollout: "exp-1", variant: "control", isActiveFeature: false, variables: [] }];
const featureToggles = [{ rollout: "flag-1", variant: "on", isActiveFeature: true, variables: [] }];

const memory = new Map<string, string>();
let fetchCount = 0;
let lastUrl = "";
let lastInit: RequestInit | undefined;
let fetchPayload = payloadFor(experiments, featureToggles);
let failFetch = false;

function b64(value: unknown): string {
  return btoa(JSON.stringify(value));
}

function payloadFor(exps: unknown, flags: unknown): string {
  return `${b64(exps)}.${b64(flags)}`;
}

const noAttributesHash = attributesHash(undefined);

function attributesHash(attributes: UserAttributes | undefined): string {
  return SessionStorageRolloutStatusAccessor.hashAttributes(attributes);
}

function storedFor(userId: string, exps: unknown = experiments, flags: unknown = featureToggles, hash = noAttributesHash): string {
  return `${btoa(userId)}.${hash}.${payloadFor(exps, flags)}`;
}

function resetAccessorState(): void {
  (SessionStorageRolloutStatusAccessor as unknown as { cachedData: unknown }).cachedData = null;
  memory.clear();
  fetchCount = 0;
  lastUrl = "";
  lastInit = undefined;
  failFetch = false;
  fetchPayload = payloadFor(experiments, featureToggles);

  (globalThis as unknown as { window: unknown }).window = {
    sessionStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => {
        memory.set(key, value);
      }
    }
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    fetchCount++;
    lastUrl = String(input);
    lastInit = init;
    if (failFetch) {
      throw new Error("offline");
    }
    return new Response(fetchPayload, { status: 200 });
  }) as typeof fetch;
}

function accessor(): SessionStorageRolloutStatusAccessor {
  return new SessionStorageRolloutStatusAccessor("http://localhost/hyppot", storageKey);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function tc1SameUserAfterReload(): Promise<void> {
  resetAccessorState();
  memory.set(storageKey, storedFor(userA));
  const statusAccessor = accessor();

  await statusAccessor.downloadForUser(userA);

  assert(fetchCount === 0, `TC1 expected no GET, got ${fetchCount}`);
  const status = statusAccessor.get();
  assert(status.user === userA, `TC1 user ${status.user}`);
  assert(JSON.stringify(status.experiments) === JSON.stringify(experiments), "TC1 experiments");
  assert(JSON.stringify(status.featureToggles) === JSON.stringify(featureToggles), "TC1 feature toggles");
}

async function tc2OtherUserForcesGet(): Promise<void> {
  resetAccessorState();
  memory.set(storageKey, storedFor(userA));
  const statusAccessor = accessor();

  await statusAccessor.downloadForUser(userB);

  assert(fetchCount === 1, `TC2 expected GET, got ${fetchCount}`);
  assert(statusAccessor.get().user === userB, "TC2 committed user");

  resetAccessorState();
  memory.set(storageKey, storedFor(userA));
  failFetch = true;
  const failed = accessor();
  await failed.downloadForUser(userB);
  const status = failed.get();
  assert(fetchCount === 1, `TC2 failed GET count ${fetchCount}`);
  assert(status.user === "", `TC2 failed GET must not reuse user A, got ${status.user}`);
  assert(status.experiments.length === 0 && status.featureToggles.length === 0, "TC2 failed GET must not reuse lists");
}

async function tc3BrokenRecordForcesGet(): Promise<void> {
  const broken = ["user,experiments", "only-one-segment", "@@@.@@@.@@@"];
  for (const value of broken) {
    resetAccessorState();
    memory.set(storageKey, value);
    const statusAccessor = accessor();
    await statusAccessor.downloadForUser(userA);
    assert(fetchCount === 1, `TC3 ${value} expected GET, got ${fetchCount}`);
  }
}

async function tc4MemoryRoundTrip(): Promise<void> {
  resetAccessorState();
  const statusAccessor = accessor();

  await statusAccessor.downloadForUser(userA);
  assert(fetchCount === 1, `TC4 expected one GET, got ${fetchCount}`);

  const status = statusAccessor.get();
  assert(JSON.stringify(status.experiments) === JSON.stringify(experiments), "TC4 experiments from memory");
  assert(JSON.stringify(status.featureToggles) === JSON.stringify(featureToggles), "TC4 feature toggles from memory");

  const stored = memory.get(storageKey) ?? "";
  const parts = stored.split(".");
  assert(parts.length === 4, `TC4 stored parts ${parts.length}`);
  assert(atob(parts[0]) === userA, "TC4 stored user");

  const readsBefore = fetchCount;
  await statusAccessor.downloadForUser(userA);
  statusAccessor.get();
  assert(fetchCount === readsBefore, "TC4 same page must not GET again");
}

async function staleResponseDoesNotOverwriteSessionHit(): Promise<void> {
  resetAccessorState();
  memory.set(storageKey, storedFor(userB));
  let resolveFetch: (response: Response) => void = () => undefined;
  globalThis.fetch = (() => {
    fetchCount++;
    return new Promise<Response>(resolve => {
      resolveFetch = resolve;
    });
  }) as typeof fetch;

  const statusAccessor = accessor();
  const pending = statusAccessor.downloadForUser(userA);
  await statusAccessor.downloadForUser(userB);
  resolveFetch(new Response(`${b64([{ rollout: "exp-1", variant: "from-a", isActiveFeature: false, variables: [] }])}.${b64([])}`, { status: 200 }));
  await pending;

  assert(memory.get(storageKey) === storedFor(userB), "stale GET overwrote sessionStorage");
  assert(statusAccessor.get().user === userB, "stale GET became the active user");
}

async function userIdIsEncodedInTheQuery(): Promise<void> {
  resetAccessorState();
  const userId = "a b&c=d+e#f";
  const statusAccessor = accessor();

  await statusAccessor.downloadForUser(userId);

  assert(lastUrl.includes(`userId=${encodeURIComponent(userId)}`), `query was ${lastUrl}`);
  assert(!lastUrl.includes("userId=a b"), "raw user id leaked into the query");
}

async function attributesArePostedInTheBody(): Promise<void> {
  resetAccessorState();
  const statusAccessor = accessor();

  await statusAccessor.downloadForUser(userA, { country: "PL", age: 31, beta: true });

  assert(lastInit?.method === "POST", `method ${lastInit?.method}`);
  assert(!lastUrl.includes("userId="), `attributes request must not use the query, url ${lastUrl}`);
  const body = JSON.parse(String(lastInit?.body));
  assert(body.userId === userA, `body user ${body.userId}`);
  assert(JSON.stringify(body.attributes) === JSON.stringify({ country: "PL", age: 31, beta: true }), `body attributes ${lastInit?.body}`);
  assert(statusAccessor.get().user === userA, "attributes request committed user");
}

async function emptyAttributesUseTheGet(): Promise<void> {
  resetAccessorState();
  const statusAccessor = accessor();

  await statusAccessor.downloadForUser(userA, {});

  assert(lastInit?.method === undefined || lastInit.method === "GET", `method ${lastInit?.method}`);
  assert(lastUrl.includes(`userId=${userA}`), `url ${lastUrl}`);
}

async function otherAttributesForceAFetch(): Promise<void> {
  resetAccessorState();
  memory.set(storageKey, storedFor(userA, experiments, featureToggles, attributesHash({ plan: "free" })));
  await accessor().downloadForUser(userA, { plan: "pro" });
  assert(fetchCount === 1, `stored result for other attributes was reused, fetches ${fetchCount}`);

  resetAccessorState();
  memory.set(storageKey, storedFor(userA));
  await accessor().downloadForUser(userA, { plan: "pro" });
  assert(fetchCount === 1, `stored result without attributes was reused, fetches ${fetchCount}`);

  resetAccessorState();
  const statusAccessor = accessor();
  await statusAccessor.downloadForUser(userA, { plan: "free" });
  await statusAccessor.downloadForUser(userA, { plan: "pro" });
  assert((fetchCount as number) === 2, `result in memory for other attributes was reused, fetches ${fetchCount}`);
}

async function sameAttributesInAnotherOrderReuseTheCache(): Promise<void> {
  resetAccessorState();
  memory.set(storageKey, storedFor(userA, experiments, featureToggles, attributesHash({ country: "PL", plan: "pro" })));

  await accessor().downloadForUser(userA, { plan: "pro", country: "PL" });

  assert(fetchCount === 0, `expected cache hit, fetches ${fetchCount}`);
  assert(attributesHash({ a: "1" }) !== attributesHash({ a: 1 }), "string and number must hash differently");
  assert(attributesHash({}) === noAttributesHash, "empty attributes equal no attributes");
}

async function failedFetchForOtherAttributesDoesNotReuseTheOldResult(): Promise<void> {
  resetAccessorState();
  const statusAccessor = accessor();
  await statusAccessor.downloadForUser(userA, { plan: "pro" });
  assert(statusAccessor.get().experiments.length === 1, "result for plan pro committed");

  failFetch = true;
  await statusAccessor.downloadForUser(userA, { plan: "free" });
  const status = statusAccessor.get();
  assert(status.experiments.length === 0 && status.featureToggles.length === 0,
    `failed fetch for other attributes reused the old result: ${JSON.stringify(status)}`);
}

async function main(): Promise<void> {
  await tc1SameUserAfterReload();
  await tc2OtherUserForcesGet();
  await tc3BrokenRecordForcesGet();
  await tc4MemoryRoundTrip();
  await staleResponseDoesNotOverwriteSessionHit();
  await userIdIsEncodedInTheQuery();
  await attributesArePostedInTheBody();
  await emptyAttributesUseTheGet();
  await otherAttributesForceAFetch();
  await sameAttributesInAnotherOrderReuseTheCache();
  await failedFetchForOtherAttributesDoesNotReuseTheOldResult();
  console.log("session storage assignment cache: ok");
}

main().catch(error => {
  console.error(error);
  throw error;
});
