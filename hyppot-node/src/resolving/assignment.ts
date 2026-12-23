import type { IExperimentDefinition, ITargetingCondition, IVariantDefinition, IVariantInstance } from '@hyppot/types';
import type { FeatureToggleDefinition } from './definitions';
import { bucketOf } from './hash';
import { matchesAll, UserAttributes } from './targeting';

export const FeatureToggleOn = 'On';
export const FeatureToggleOff = 'Off';

/**
 * Which variant a user gets, as VariantAssignment in .NET: an include list wins, then the targeting conditions gate
 * the bucket of the user, and the bucket walks the variants by their percentages, skipping the ones that exclude
 * the user. Undefined when the user is outside every variant.
 */
export function assignVariant<T extends Pick<IVariantDefinition, 'audience'>>(variants: T[], userId: string, salt: string,
  targeting?: ITargetingCondition[], attributes?: UserAttributes | null): T | undefined {
  const included = variants.find((v) => (v.audience.includeList ?? []).includes(userId));
  if (included) return included;

  if (targeting && targeting.length > 0 && !matchesAll(targeting, attributes)) return undefined;

  let bucket = bucketOf(salt, userId);
  for (const variant of variants) {
    if ((variant.audience.excludeList ?? []).includes(userId)) continue;
    if (variant.audience.percentage > bucket) return variant;
    bucket -= variant.audience.percentage;
  }
  return undefined;
}

/** The variant of an active experiment; a re-randomized phase hashes its salt instead of the id (ADR 0008). */
export function resolveExperimentVariant(experiment: IExperimentDefinition, userId: string,
  attributes?: UserAttributes | null): IVariantInstance | undefined {
  if (!experiment.isActive) return undefined;

  const variant = assignVariant(experiment.variants, userId, experiment.assignmentSalt ?? experiment.id,
    experiment.targeting, attributes);
  return variant && instance(experiment.id, variant.id, variant.variables ?? [], false);
}

/** A toggle is On for the users its audience assigns, otherwise Off; a toggle without an audience is Off. */
export function resolveFeatureToggleVariant(toggle: FeatureToggleDefinition, userId: string,
  attributes?: UserAttributes | null): IVariantInstance {
  const trackExposures = (toggle.trackedConversions ?? []).length > 0;
  const audience = toggle.audience;
  const on = audience && assignVariant([{ audience }], userId, toggle.id, audience.conditions, attributes);
  return on
    ? instance(toggle.id, FeatureToggleOn, toggle.onConfiguration ?? [], trackExposures)
    : instance(toggle.id, FeatureToggleOff, toggle.offConfiguration ?? [], trackExposures);
}

function instance(rollout: string, variant: string, variables: IVariantInstance['variables'],
  trackExposures: boolean): IVariantInstance {
  return { rollout, variant, isActiveFeature: variant === FeatureToggleOn, variables, trackExposures };
}
