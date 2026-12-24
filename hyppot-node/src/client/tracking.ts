import { randomUUID } from 'node:crypto';
import type { IExperimentConversionModel, IExperimentImpressionModel } from '@hyppot/types';
import { FeatureToggleOff, FeatureToggleOn } from '../resolving/assignment';
import { HyppotRetryLaterError } from './errors';
import type { Http } from './http';
import type { VariableValue } from './variant';

interface Event {
  user: string;
  /** Now by default. */
  eventDate?: Date;
  /** A repeated event with the same key is ignored. */
  deduplicationKey?: string;
}

export interface ImpressionEvent extends Event {
  experiment: string;
  variant: string;
}

export interface ExposureEvent extends Event {
  featureToggle: string;
  isOn: boolean;
}

export interface ConversionEvent extends Event {
  conversionType: string;
  /** A new random key by default, so each call counts, as Conversion.Create in .NET. */
  deduplicationKey?: string;
  metrics?: Record<string, VariableValue>;
}

export interface HyppotTracking {
  /** Records that the user saw the variant of an experiment, as IRolloutTracker.TrackImpressionAsync. */
  trackImpression(event: ImpressionEvent): Promise<void>;
  /** Records that the user reached the code the feature toggle guards; ignored for toggles that track no conversions. */
  trackFeatureToggleExposure(event: ExposureEvent): Promise<void>;
  trackConversion(event: ConversionEvent): Promise<void>;
  /** Marks user IDs as one person, e.g. the anonymous ID and the account ID; up to 2000 at once. */
  aliasUsers(userIds: string[], keepAtLeastUntil?: Date): Promise<void>;
  /** The other user IDs aliased with the user. */
  getUserAliases(userId: string): Promise<string[]>;
}

export interface RetryOptions {
  retries: number;
  maxWait: number;
}

const firstBackoff = 500;

// Sending again is safe: the server drops a repeated event by its deduplication key.
async function postWithRetries(http: Http, path: string, body: unknown, { retries, maxWait }: RetryOptions): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await http.post(path, body);
    } catch (e) {
      if (!(e instanceof HyppotRetryLaterError) || attempt >= retries || (e.retryAfter ?? 0) > maxWait) throw e;
      const wait = Math.max(e.retryAfter ?? 0, firstBackoff * 2 ** attempt);
      // Up to half again at random, so clients refused together do not all come back at once.
      await new Promise((resolve) => setTimeout(resolve, wait * (1 + Math.random() / 2)));
    }
  }
}

export function createTracking(http: Http, retry: RetryOptions): HyppotTracking {
  const impression = ({ experiment, variant, user, eventDate, deduplicationKey }: ImpressionEvent, kind?: string) =>
    postWithRetries(http, 'track/impression', {
      experiment, variant, user, eventDate: eventDate ?? new Date(), deduplicationKey, kind,
    } satisfies IExperimentImpressionModel, retry);

  return {
    trackImpression: (event) => impression(event),
    trackFeatureToggleExposure: ({ featureToggle, isOn, ...event }) =>
      impression({ ...event, experiment: featureToggle, variant: isOn ? FeatureToggleOn : FeatureToggleOff }, 'featureToggle'),
    trackConversion: ({ conversionType, user, eventDate, deduplicationKey, metrics }) =>
      postWithRetries(http, 'track/conversion', {
        conversionType: { type: conversionType },
        user,
        eventDate: eventDate ?? new Date(),
        deduplicationKey: deduplicationKey ?? randomUUID(),
        metrics: Object.entries(metrics ?? {}).map(([name, value]) => ({ name, value })),
      } satisfies IExperimentConversionModel, retry),
    aliasUsers: (userIds, keepAtLeastUntil) => http.post('userAlias', { userIds, keepAtLeastUntil }),
    getUserAliases: (userId) => http.get<string[]>(`userAlias/${encodeURIComponent(userId)}`),
  };
}
