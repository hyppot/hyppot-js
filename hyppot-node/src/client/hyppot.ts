import type { IExperimentDefinition } from '@hyppot/types';
import { version } from '../version';
import { resolveExperimentVariant, resolveFeatureToggleVariant } from '../resolving/assignment';
import type { FeatureToggleDefinition } from '../resolving/definitions';
import type { UserAttributes } from '../resolving/targeting';
import { HyppotError } from './errors';
import { createHttp } from './http';
import { Snapshot } from './snapshot';
import { createStatistics, HyppotStatistics } from './statistics';
import { createTracking, HyppotTracking } from './tracking';
import { createWebhookHandler, WebhookHandler } from './webhook';
import { ResolvedVariant, resolvedVariant } from './variant';

export interface HyppotOptions {
  /** Where Hyppot runs, e.g. https://hyppot.example.com. */
  baseUrl: string | URL;
  /** An API key from Settings → API keys. */
  apiKey: string;
  /**
   * The environment whose definitions the client reads and where its events are counted, as
   * HyppotSdkConfig.Environment; by default the environment of the API key. A key of another environment is refused.
   */
  environment?: string;
  /** The path Hyppot is mapped under; "hyppot" by default, as HyppotSdkConfig.PathPrefix. */
  pathPrefix?: string;
  /** How long the definitions are used before a refresh in the background, in milliseconds; 5 minutes by default. */
  cacheLifetime?: number;
  /** How long a request to Hyppot may take before it fails, in milliseconds; 100 seconds by default, as HttpClient.Timeout. */
  timeout?: number;
  /** How many times an impression or conversion refused with 429 or 503 is sent again before the call throws; 2 by default. */
  trackingRetries?: number;
  /**
   * The longest Retry-After a tracking call waits for, in milliseconds; 5 seconds by default. A longer one throws
   * HyppotRetryLaterError at once, so a request is not held up and the caller can keep the event and send it later.
   */
  maxTrackingRetryWait?: number;
  /** Downloads the definitions when the client is created, so the first resolve does not wait; true by default. */
  preload?: boolean;
  /** Called with errors that no call can throw, such as a failed refresh in the background. */
  onError?: (error: unknown) => void;
  /** The fetch implementation; the global one by default. */
  fetch?: typeof fetch;
}

export interface Hyppot extends HyppotTracking, HyppotStatistics {
  /** The variant of the experiment for the user; undefined when the experiment is unknown, inactive or excludes the user. */
  resolveExperiment(experimentId: string, userId: string, attributes?: UserAttributes | null): Promise<ResolvedVariant | undefined>;
  /** The On or Off variant of the feature toggle for the user; throws for an unknown toggle, as Hyppot.Sdk. */
  resolveFeatureToggle(featureToggleId: string, userId: string, attributes?: UserAttributes | null): Promise<ResolvedVariant>;
  /** Downloads the definitions now; resolves keep using the previous ones until it completes. */
  refresh(): Promise<void>;
  /**
   * Drops the cached definitions, so the next resolve downloads them from the server, as `IHyppotCache.ClearCache()`
   * in Hyppot.Sdk; call it on every instance when a change reaches only one of them.
   */
  clearCache(): void;
  /**
   * A `(req, res)` handler for Node http or Express that receives Hyppot webhooks and downloads the definitions
   * after a change, so a killed toggle is off within seconds; mount it before any JSON body parser.
   */
  webhookHandler(options: { secret: string }): WebhookHandler;
}

interface Definitions {
  experiments: Map<string, IExperimentDefinition>;
  featureToggles: Map<string, FeatureToggleDefinition>;
}

const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((item) => [item.id, item]));

export function createHyppot(options: HyppotOptions): Hyppot {
  const onError = options.onError ?? ((error: unknown) => console.error('Hyppot:', error));
  const http = createHttp({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    environment: options.environment,
    pathPrefix: options.pathPrefix ?? 'hyppot',
    sdkVersion: version,
    timeout: options.timeout ?? 100_000,
    fetch: options.fetch ?? fetch,
  });

  const definitions = new Snapshot<Definitions>(async () => {
    const [experiments, featureToggles] = await Promise.all([
      http.get<IExperimentDefinition[]>('experiment'),
      http.get<FeatureToggleDefinition[]>('featureToggle'),
    ]);
    return { experiments: byId(experiments), featureToggles: byId(featureToggles) };
  }, options.cacheLifetime ?? 5 * 60_000, onError);
  if (options.preload ?? true) definitions.refresh().catch(onError);

  return {
    ...createTracking(http, { retries: options.trackingRetries ?? 2, maxWait: options.maxTrackingRetryWait ?? 5_000 }),
    ...createStatistics(http),
    async resolveExperiment(experimentId, userId, attributes) {
      const experiment = (await definitions.get()).experiments.get(experimentId);
      const instance = experiment && resolveExperimentVariant(experiment, userId, attributes);
      return instance && resolvedVariant(instance);
    },
    async resolveFeatureToggle(featureToggleId, userId, attributes) {
      const toggle = (await definitions.get()).featureToggles.get(featureToggleId);
      if (!toggle) throw new HyppotError(`Feature toggle ${featureToggleId} not found`);
      return resolvedVariant(resolveFeatureToggleVariant(toggle, userId, attributes));
    },
    async refresh() {
      await definitions.refresh();
    },
    clearCache() {
      definitions.clear();
    },
    webhookHandler({ secret }) {
      return createWebhookHandler(secret, () => definitions.refresh(), onError);
    },
  };
}
