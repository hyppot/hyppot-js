import type { IExperimentDefinition, IVariantInstance } from "@hyppot/types";
import { HyppotConfiguration } from "./HyppotConfiguration";
import { RolloutResolver } from "./resolving/RolloutResolver";
import { IRolloutResolver } from "./resolving/IRolloutResolver";
import { IRolloutStatusAccessor } from "./resolving/IRolloutStatusAccessor";
import { IResolvedVariant } from "./resolving/IResolvedVariant";
import { SessionStorageRolloutStatusAccessor } from "./resolving/SessionStorageRolloutStatusAccessor";
import { RolloutTracker } from "./tracking/ExperimentTracker";
import { IRolloutTracker } from "./tracking/IExperimentTracker";
import { TrackingApiClient } from "./tracking/TrackingApiClient";
import type { UserAttributes } from "./resolving/UserAttributes";

export function configureHyppot(configure: (config: HyppotConfiguration) => void): { resolver: IRolloutResolver, tracker: IRolloutTracker } {
  const config = new HyppotConfiguration();
  configure(config);
  const base = config.baseUrl.replace(/\/+$/, "");
  const prefix = config.prefix.startsWith("/") ? config.prefix : `/${config.prefix}`;
  const baseUrl = new URL(`${base}${prefix}`).toString();
  const tracker = new RolloutTracker(
    new TrackingApiClient(baseUrl, config.environment, config.trackingRequestTimeoutMs),
    // Each environment has its own queue, so events wait for a page of their environment to send them.
    config.environment ? `${config.eventQueueStorageKey}:${config.environment}` : config.eventQueueStorageKey,
    { maxEvents: config.eventQueueMaxEvents, maxAgeMs: config.eventQueueMaxAgeMs }
  );
  return {
    resolver: new RolloutResolver(new SessionStorageRolloutStatusAccessor(baseUrl, config.experimentStatusKey, config.environment), tracker, config),
    tracker: tracker
  };
}

export {
  RolloutResolver,
  HyppotConfiguration
};

export type {
  IRolloutStatusAccessor,
  IExperimentDefinition,
  IVariantInstance,
  IResolvedVariant,
  IRolloutResolver,
  IRolloutTracker,
  UserAttributes
};
