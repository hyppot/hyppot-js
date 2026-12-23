import type {
  IConversionStatistics, IMetricStatistics, ISampleRatioCheck,
  SampleAdequacyLevel as AdequacyLevel, SampleRatioStatus as RatioStatus,
} from '@hyppot/types';
import type { Http } from './http';

// Plain values rather than the generated enums, whose build does not load in Node; `satisfies` keeps them in step.
export const SampleRatioStatus = { Ok: 0, Mismatch: 1, NotEnoughData: 2, NotApplicable: 3 } as const satisfies Record<keyof typeof RatioStatus, RatioStatus>;
export const SampleAdequacyLevel = { Unknown: 0, Adequate: 1, Borderline: 2, Insufficient: 3 } as const satisfies Record<keyof typeof AdequacyLevel, AdequacyLevel>;

/** Statistics of an experiment, as IExperimentStatisticsRetriever; `phase` is the current one by default. */
export interface HyppotStatistics {
  getConversionStatistics(experiment: string, conversionType: string, phase?: number): Promise<IConversionStatistics>;
  /** The metrics tracked with the conversions of the experiment. */
  getAvailableMetrics(experiment: string, conversionType: string, phase?: number): Promise<string[]>;
  getMetricStatistics(experiment: string, conversionType: string, metric: string, phase?: number): Promise<IMetricStatistics>;
  /** Whether users split between the variants as their percentages say. */
  getSampleRatio(experiment: string, phase?: number): Promise<ISampleRatioCheck>;
}

export function createStatistics(http: Http): HyppotStatistics {
  const get = <T>(endpoint: string, query: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) if (value !== undefined) params.append(name, String(value));
    return http.get<T>(`statistics/${endpoint}?${params}`);
  };

  return {
    getConversionStatistics: (experiment, conversionType, phase) =>
      get('conversions', { experiment, conversionType, phase }),
    getAvailableMetrics: (experiment, conversionType, phase) =>
      get('availableMetrics', { experiment, conversionType, phase }),
    getMetricStatistics: (experiment, conversionType, metric, phase) =>
      get('metric', { experiment, conversionType, metric, phase }),
    getSampleRatio: (experiment, phase) => get('sampleRatio', { experiment, phase }),
  };
}
