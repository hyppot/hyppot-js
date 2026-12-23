import type { ITargetingCondition } from '@hyppot/types';
import { compareVersions, parseVersion } from './semver';

/** Attribute values of a user; a Date is compared as UTC round-trip text (an invalid one as missing), other objects as their JSON text. */
export type UserAttributes = Record<string, unknown>;

/**
 * Port of TargetingEvaluator in .NET (ADR 0016), checked by the shared targeting vectors. Values are compared as
 * text ignoring case; a missing or null attribute fails every operator except NotExists, and an operator this SDK
 * does not know fails, so a newer definition never targets more users than intended.
 */
export function matchesAll(conditions: ITargetingCondition[] | undefined, attributes?: UserAttributes | null): boolean {
  return (conditions ?? []).every((condition) => matches(condition, attributes));
}

export function matches(condition: ITargetingCondition, attributes?: UserAttributes | null): boolean {
  const raw = attributes != null && Object.prototype.hasOwnProperty.call(attributes, condition.attribute)
    ? attributes[condition.attribute]
    : undefined;
  const value = normalize(raw);

  const operator: string = condition.operator;
  if (operator === 'NotExists') return value === undefined;
  if (value === undefined) return false;

  const values = condition.values ?? [];
  const folded = fold(value);
  switch (operator) {
    case 'Exists': return true;
    case 'In': return values.some((v) => fold(v) === folded);
    case 'NotIn': return !values.some((v) => fold(v) === folded);
    case 'Contains': return values.some((v) => folded.includes(fold(v)));
    case 'StartsWith': return values.some((v) => folded.startsWith(fold(v)));
    case 'EndsWith': return values.some((v) => folded.endsWith(fold(v)));
    case 'Gt': return compareNumbers(raw, value, values, (c) => c > 0);
    case 'Gte': return compareNumbers(raw, value, values, (c) => c >= 0);
    case 'Lt': return compareNumbers(raw, value, values, (c) => c < 0);
    case 'Lte': return compareNumbers(raw, value, values, (c) => c <= 0);
    case 'SemverGt': return compareSemver(value, values, (c) => c > 0);
    case 'SemverGte': return compareSemver(value, values, (c) => c >= 0);
    case 'SemverLt': return compareSemver(value, values, (c) => c < 0);
    case 'SemverLte': return compareSemver(value, values, (c) => c <= 0);
    default: return false;
  }
}

function normalize(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  // Seven fractional digits, as DateTime.ToString("O") of a UTC DateTime in .NET.
  if (value instanceof Date) return isNaN(value.getTime()) ? undefined : value.toISOString().replace(/Z$/, '0000Z');
  return JSON.stringify(value);
}

/**
 * Simple upper-casing per code point, like OrdinalIgnoreCase in .NET: no expansions ("ß" stays) and no mapping of
 * other letters onto ASCII ("ı" and "ſ" stay).
 */
function fold(text: string): string {
  let result = '';
  for (const ch of text) {
    const upper = ch.toUpperCase();
    const ontoAscii = ch.charCodeAt(0) > 0x7f && upper.charCodeAt(0) <= 0x7f;
    result += upper.length === ch.length && !ontoAscii ? upper : ch;
  }
  return result;
}

// What double.TryParse in .NET accepts with a leading sign, a decimal point and an exponent
const numberPattern = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function parseNumber(text: string): number | undefined {
  if (!numberPattern.test(text)) return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

function compareNumbers(raw: unknown, value: string, values: string[], accept: (c: number) => boolean): boolean {
  if (typeof raw === 'boolean') return false;
  const actual = parseNumber(value);
  if (actual === undefined) return false;
  return values.some((v) => {
    const expected = parseNumber(v);
    return expected !== undefined && accept(actual < expected ? -1 : actual > expected ? 1 : 0);
  });
}

function compareSemver(value: string, values: string[], accept: (c: number) => boolean): boolean {
  const actual = parseVersion(value);
  if (!actual) return false;
  return values.some((v) => {
    const expected = parseVersion(v);
    return expected !== undefined && accept(compareVersions(actual, expected));
  });
}
