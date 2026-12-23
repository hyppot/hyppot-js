import type { IAudienceDefinition, ITrackedConversion, IVariableDefinition, IVariableInstance } from '@hyppot/types';

/** A feature toggle as the Hyppot API returns it to SDKs. */
export interface FeatureToggleDefinition {
  id: string;
  displayName?: string;
  configurationOptions?: IVariableDefinition[];
  offConfiguration: IVariableInstance[];
  onConfiguration: IVariableInstance[];
  audience?: IAudienceDefinition | null;
  backendOnly?: boolean;
  trackedConversions?: ITrackedConversion[];
}
