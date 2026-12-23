import { randomUUID } from 'node:crypto';
import type { IExperimentConversionModel, IExperimentImpressionModel } from '@hyppot/types';
import { FeatureToggleOff, FeatureToggleOn } from '../resolving/assignment';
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

export function createTracking(http: Http): HyppotTracking {
  const impression = ({ experiment, variant, user, eventDate, deduplicationKey }: ImpressionEvent, kind?: string) =>
    http.post('track/impression', {
      experiment, variant, user, eventDate: eventDate ?? new Date(), deduplicationKey, kind,
    } satisfies IExperimentImpressionModel);

  return {
    trackImpression: (event) => impression(event),
    trackFeatureToggleExposure: ({ featureToggle, isOn, ...event }) =>
      impression({ ...event, experiment: featureToggle, variant: isOn ? FeatureToggleOn : FeatureToggleOff }, 'featureToggle'),
    trackConversion: ({ conversionType, user, eventDate, deduplicationKey, metrics }) =>
      http.post('track/conversion', {
        conversionType: { type: conversionType },
        user,
        eventDate: eventDate ?? new Date(),
        deduplicationKey: deduplicationKey ?? randomUUID(),
        metrics: Object.entries(metrics ?? {}).map(([name, value]) => ({ name, value })),
      } satisfies IExperimentConversionModel),
    aliasUsers: (userIds, keepAtLeastUntil) => http.post('userAlias', { userIds, keepAtLeastUntil }),
    getUserAliases: (userId) => http.get<string[]>(`userAlias/${encodeURIComponent(userId)}`),
  };
}
