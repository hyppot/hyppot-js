import { IResolvedVariant } from "./IResolvedVariant";
import type { UserAttributes } from "./UserAttributes";

export interface IRolloutResolver {
  initialize(userId: string, attributes?: UserAttributes | null): Promise<void>;
  /** Replaces the attributes of the user and, once initialized, loads the assignments again. */
  setAttributes(attributes: UserAttributes | null): Promise<void>;
  resolveExperiment(experimentId: string): IResolvedVariant | null;
  resolveFeatureToggle(featureToggleId: string): IResolvedVariant | null;
  readonly isReady: boolean;
}
