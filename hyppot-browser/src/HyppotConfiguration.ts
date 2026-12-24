import type { UserAttributes } from "./resolving/UserAttributes";

export const defaultEventQueueStorageKey = "Hyppot_Events";

export class HyppotConfiguration {
  prefix: string = '/hyppot';
  baseUrl: string = 'http://localhost:8080';
  /** Key of the Hyppot environment, sent with every request. Null uses the default environment. */
  environment: string | null = null;
  experimentStatusKey = "Hyppot_Ex";
  /** localStorage key for impressions and conversions that Hyppot has not accepted yet (`<key>:<environment>` with an environment). */
  eventQueueStorageKey = defaultEventQueueStorageKey;
  /** Most events kept in that queue. Past it, impressions are dropped before conversions. */
  eventQueueMaxEvents: number = 500;
  /** Events waiting longer than this, in milliseconds, are dropped. Default: 7 days. */
  eventQueueMaxAgeMs: number = 7 * 24 * 60 * 60 * 1000;
  /** A tracking request without an answer after this many milliseconds is aborted and retried. */
  trackingRequestTimeoutMs: number = 10 * 1000;
  configureRequest: (request: any) => void = () => {};
  autoTrackImpressions: boolean = true;
  /** Attributes of the user matched against targeting conditions. Change them later with `resolver.setAttributes()`. */
  attributes: UserAttributes | null = null;
  /** How often to reload assignments, in milliseconds. Null disables automatic refresh. */
  experimentRefreshIntervalMs: number | null = 5 * 60 * 1000;
}
