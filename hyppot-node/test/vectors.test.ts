import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ConditionOperator, IExperimentDefinition, ITargetingCondition } from '@hyppot/types';
import { bucketOf } from '../src/resolving/hash';
import { matchesAll } from '../src/resolving/targeting';
import { resolveExperimentVariant, resolveFeatureToggleVariant } from '../src/resolving/assignment';

// Generated and checked by ResolveVectorsTests in Hyppot.Tests (ADR 0021); npm runs the tests in the package directory.
const load = (name: string) => JSON.parse(readFileSync(join(process.cwd(), 'test', 'vectors', name), 'utf8'));

interface Case { userId: string; attributes?: Record<string, unknown> | null; expected: string | null }
interface Lists { include?: string[]; exclude?: string[] }
interface ExperimentVector {
  name: string; id: string; active?: boolean; assignmentSalt?: string; targeting?: ITargetingCondition[];
  variants: (Lists & { id: string; percentage: number })[]; cases: Case[];
}
interface ToggleVector {
  name: string; id: string; audience: (Lists & { percentage: number; conditions?: ITargetingCondition[] }) | null;
  cases: Case[];
}

const resolve = load('resolve-vectors.json') as {
  buckets: { salt: string; userId: string; bucket: number }[];
  experiments: ExperimentVector[];
  featureToggles: ToggleVector[];
};
const targeting = load('targeting-vectors.json') as {
  vectors: { name: string; conditions: ITargetingCondition[]; attributes: Record<string, unknown> | null; expected: boolean }[];
};

const audience = (lists: Lists & { percentage: number; conditions?: ITargetingCondition[] }) => ({
  percentage: lists.percentage,
  includeList: lists.include ?? [],
  excludeList: lists.exclude ?? [],
  conditions: lists.conditions ?? []
});

for (const b of resolve.buckets) {
  test(`bucket of ${b.salt}:${b.userId}`, () => assert.equal(bucketOf(b.salt, b.userId), b.bucket));
}

for (const v of targeting.vectors) {
  test(`targeting: ${v.name}`, () => assert.equal(matchesAll(v.conditions, v.attributes), v.expected));
}

test('targeting: an operator this SDK does not know fails', () => {
  const condition = { attribute: 'country', operator: 'Matches' as ConditionOperator, values: ['PL'] };
  assert.equal(matchesAll([condition], { country: 'PL' }), false);
});

for (const e of resolve.experiments) {
  const experiment = {
    id: e.id,
    isActive: e.active ?? true,
    assignmentSalt: e.assignmentSalt,
    targeting: e.targeting ?? [],
    variants: e.variants.map((v) => ({ id: v.id, audience: audience(v), variables: [] }))
  } as unknown as IExperimentDefinition;

  for (const c of e.cases) {
    test(`experiment ${e.name}: ${c.userId}`, () =>
      assert.equal(resolveExperimentVariant(experiment, c.userId, c.attributes)?.variant ?? null, c.expected));
  }
}

for (const t of resolve.featureToggles) {
  const toggle = {
    id: t.id,
    audience: t.audience && audience(t.audience),
    onConfiguration: [{ name: 'state', value: 'on' }],
    offConfiguration: [{ name: 'state', value: 'off' }]
  };

  for (const c of t.cases) {
    test(`feature toggle ${t.name}: ${c.userId}`, () => {
      const result = resolveFeatureToggleVariant(toggle, c.userId, c.attributes);
      assert.equal(result.variant, c.expected);
      assert.equal(result.isActiveFeature, c.expected === 'On');
      assert.deepEqual(result.variables, [{ name: 'state', value: c.expected === 'On' ? 'on' : 'off' }]);
    });
  }
}

test('targeting: a Date is compared as the round-trip text of a UTC DateTime in .NET', () => {
  // DateTime.ToString("O") in .NET writes seven fractional digits: 2026-12-19T08:30:00.1230000Z.
  const condition = { attribute: 'signedUpAt', operator: 'In' as ConditionOperator, values: ['2026-12-19T08:30:00.1230000Z'] };
  assert.equal(matchesAll([condition], { signedUpAt: new Date('2026-12-19T08:30:00.123Z') }), true);
});

test('targeting: an invalid Date counts as a missing attribute instead of throwing', () => {
  const attributes = { signedUpAt: new Date('not a date') };
  assert.equal(matchesAll([{ attribute: 'signedUpAt', operator: 'Exists' as ConditionOperator, values: [] }], attributes), false);
  assert.equal(matchesAll([{ attribute: 'signedUpAt', operator: 'NotExists' as ConditionOperator, values: [] }], attributes), true);
});
