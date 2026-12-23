import type { IVariableInstance, IVariantInstance } from '@hyppot/types';

export type VariableValue = string | number | boolean | null;

/** A resolved variant, as VariantInstance in .NET and IResolvedVariant in hyppot-browser. */
export interface ResolvedVariant {
  readonly rollout: string;
  readonly variant: string;
  /** True for the On variant of a feature toggle. */
  readonly isEnabled: boolean;
  /** The toggle tracks conversions, so an exposure should be tracked when the feature is shown. */
  readonly trackExposures: boolean;
  readonly variables: IVariableInstance[];
  /** The value of a variable of the variant, null when the variant does not set it. */
  getVariableValue(name: string): VariableValue;
}

export function resolvedVariant(instance: IVariantInstance): ResolvedVariant {
  return {
    rollout: instance.rollout,
    variant: instance.variant,
    isEnabled: instance.isActiveFeature,
    trackExposures: instance.trackExposures,
    variables: instance.variables,
    getVariableValue(name) {
      const value = instance.variables.find((v) => v.name === name)?.value;
      if (value === undefined || value === null) return null;
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
      throw new TypeError(`Variable ${name} is neither a string, number, boolean, nor null`);
    },
  };
}
