/**
 * SemVer 2.0 precedence, as SemanticVersion in .NET: a leading "v" and missing minor or patch parts are allowed,
 * build metadata is ignored.
 */
export interface SemanticVersion {
  core: [bigint, bigint, bigint];
  preRelease: string[];
}

const digits = /^[0-9]+$/;
const identifier = /^[0-9A-Za-z-]+$/;

export function parseVersion(text: string): SemanticVersion | undefined {
  let s = text.trim();
  if (s.startsWith('v') || s.startsWith('V')) s = s.slice(1);

  const plus = s.indexOf('+');
  if (plus >= 0) s = s.slice(0, plus);

  let preRelease: string[] = [];
  const dash = s.indexOf('-');
  if (dash >= 0) {
    preRelease = s.slice(dash + 1).split('.');
    if (preRelease.some((p) => !identifier.test(p))) return undefined;
    s = s.slice(0, dash);
  }

  const parts = s.split('.');
  if (parts.length > 3 || parts.some((p) => !digits.test(p))) return undefined;

  const core: [bigint, bigint, bigint] = [0n, 0n, 0n];
  for (let i = 0; i < parts.length; i++) {
    core[i] = BigInt(parts[i]);
    // .NET parses each part as a 64-bit integer, so larger parts make the version invalid there too
    if (core[i] > 9223372036854775807n) return undefined;
  }
  return { core, preRelease };
}

const sign = <T extends number | bigint | string>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);

export function compareVersions(a: SemanticVersion, b: SemanticVersion): number {
  for (let i = 0; i < 3; i++) {
    const c = sign(a.core[i], b.core[i]);
    if (c !== 0) return c;
  }

  if (a.preRelease.length === 0 || b.preRelease.length === 0) return sign(b.preRelease.length, a.preRelease.length);

  for (let i = 0; i < Math.min(a.preRelease.length, b.preRelease.length); i++) {
    const c = compareIdentifiers(a.preRelease[i], b.preRelease[i]);
    if (c !== 0) return c;
  }
  return sign(a.preRelease.length, b.preRelease.length);
}

function compareIdentifiers(a: string, b: string): number {
  const aNumeric = digits.test(a);
  const bNumeric = digits.test(b);
  if (aNumeric && bNumeric) {
    const x = a.replace(/^0+/, '');
    const y = b.replace(/^0+/, '');
    return x.length !== y.length ? sign(x.length, y.length) : sign(x, y);
  }
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  return sign(a, b);
}
