import { createHash } from 'node:crypto';

/** Bucket 0..99 of a user: SHA-256 of "<salt>:<userId>", first 4 bytes big-endian, mod 100 (as PortableHasher in .NET). */
export function bucketOf(salt: string, userId: string): number {
  return createHash('sha256').update(`${salt}:${userId}`, 'utf8').digest().readUInt32BE(0) % 100;
}
