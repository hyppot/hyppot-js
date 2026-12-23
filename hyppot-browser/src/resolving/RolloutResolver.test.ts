import { HyppotConfiguration } from "../HyppotConfiguration";
import { IRolloutTracker } from "../tracking/IExperimentTracker";
import { ICachedRolloutStatus } from "./ICachedRolloutStatus";
import { IRolloutStatusAccessor } from "./IRolloutStatusAccessor";
import { RolloutResolver } from "./RolloutResolver";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

const user = "user-1";
const status = {
  user,
  experiments: [{ rollout: "exp-1", variant: "control", isActiveFeature: false, trackExposures: false, variables: [] }],
  featureToggles: [
    { rollout: "with-statistics", variant: "On", isActiveFeature: true, trackExposures: true, variables: [] },
    { rollout: "plain", variant: "Off", isActiveFeature: false, trackExposures: false, variables: [] }
  ]
} as unknown as ICachedRolloutStatus;

const downloads: unknown[][] = [];
const accessor: IRolloutStatusAccessor = {
  downloadForUser: async (...args: unknown[]) => { downloads.push(args); },
  refreshForUser: async () => {},
  get: () => status
};

function resolverWith(sent: unknown[], autoTrackImpressions = true, configure: (config: HyppotConfiguration) => void = () => {}): RolloutResolver {
  const tracker: IRolloutTracker = {
    trackImpression: async impression => { sent.push(impression); },
    trackConversion: async () => {}
  };
  const config = new HyppotConfiguration();
  config.autoTrackImpressions = autoTrackImpressions;
  config.experimentRefreshIntervalMs = null;
  configure(config);
  return new RolloutResolver(accessor, tracker, config);
}

async function toggleWithStatisticsSendsAnExposure(): Promise<void> {
  const sent: any[] = [];
  const resolver = resolverWith(sent);
  await resolver.initialize(user);

  const toggle = resolver.resolveFeatureToggle("with-statistics");

  assert(toggle?.variant === "On", `variant ${toggle?.variant}`);
  assert(sent.length === 1, `expected one exposure, got ${sent.length}`);
  assert(sent[0].kind === "featureToggle", `kind ${sent[0].kind}`);
  assert(sent[0].experiment === "with-statistics" && sent[0].variant === "On" && sent[0].user === user,
    `exposure ${JSON.stringify(sent[0])}`);
}

async function toggleWithoutStatisticsSendsNothing(): Promise<void> {
  const sent: unknown[] = [];
  const resolver = resolverWith(sent);
  await resolver.initialize(user);

  resolver.resolveFeatureToggle("plain");

  assert(sent.length === 0, `expected no exposure, got ${sent.length}`);
}

async function exposuresFollowAutoTrackImpressions(): Promise<void> {
  const sent: unknown[] = [];
  const resolver = resolverWith(sent, false);
  await resolver.initialize(user);

  resolver.resolveFeatureToggle("with-statistics");

  assert(sent.length === 0, `expected no exposure with autoTrackImpressions off, got ${sent.length}`);
}

async function experimentImpressionHasNoKind(): Promise<void> {
  const sent: any[] = [];
  const resolver = resolverWith(sent);
  await resolver.initialize(user);

  resolver.resolveExperiment("exp-1");

  assert(sent.length === 1 && sent[0].kind === undefined, `experiment impression ${JSON.stringify(sent[0])}`);
}

async function attributesFromTheConfigurationAreSent(): Promise<void> {
  downloads.length = 0;
  const resolver = resolverWith([], true, config => { config.attributes = { country: "PL" }; });

  await resolver.initialize(user);

  assert(JSON.stringify(downloads) === JSON.stringify([[user, { country: "PL" }]]), `downloads ${JSON.stringify(downloads)}`);
}

async function setAttributesReloadsTheAssignments(): Promise<void> {
  downloads.length = 0;
  const resolver = resolverWith([]);
  await resolver.setAttributes({ plan: "free" });
  assert(downloads.length === 0, "setAttributes before initialize must not download");

  await resolver.initialize(user);
  await resolver.setAttributes({ plan: "pro" });

  assert(JSON.stringify(downloads) === JSON.stringify([[user, { plan: "free" }], [user, { plan: "pro" }]]),
    `downloads ${JSON.stringify(downloads)}`);
  assert(resolver.isReady, "resolver ready after setAttributes");
}

async function aSwitchedUserSendsNoImpressionForTheVariantOfThePreviousOne(): Promise<void> {
  const sent: unknown[] = [];
  const tracker: IRolloutTracker = {
    trackImpression: async impression => { sent.push(impression); },
    trackConversion: async () => {}
  };
  const config = new HyppotConfiguration();
  config.experimentRefreshIntervalMs = null;
  const pending: IRolloutStatusAccessor = { downloadForUser: () => new Promise(() => {}), refreshForUser: async () => {}, get: () => status };
  const resolver = new RolloutResolver(pending, tracker, config);
  void resolver.initialize("user-2");

  resolver.resolveExperiment("exp-1");
  resolver.resolveFeatureToggle("with-statistics");

  assert(sent.length === 0, `expected no impression for the variants of ${user}, got ${JSON.stringify(sent)}`);
}

async function beforeInitializeTheImpressionGoesToTheUserOfTheStoredAssignments(): Promise<void> {
  const sent: any[] = [];
  const resolver = resolverWith(sent);

  resolver.resolveExperiment("exp-1");

  assert(sent.length === 1 && sent[0].user === user, `impression ${JSON.stringify(sent)}`);
}

async function main(): Promise<void> {
  await toggleWithStatisticsSendsAnExposure();
  await toggleWithoutStatisticsSendsNothing();
  await exposuresFollowAutoTrackImpressions();
  await experimentImpressionHasNoKind();
  await attributesFromTheConfigurationAreSent();
  await setAttributesReloadsTheAssignments();
  await aSwitchedUserSendsNoImpressionForTheVariantOfThePreviousOne();
  await beforeInitializeTheImpressionGoesToTheUserOfTheStoredAssignments();
  console.log("feature toggle exposures: ok");
}

main().catch(error => {
  console.error(error);
  throw error;
});
