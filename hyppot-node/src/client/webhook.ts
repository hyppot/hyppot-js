import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HyppotError } from './errors';

/** The header Hyppot signs each delivery with. */
export const webhookSignatureHeader = 'X-Hyppot-Signature';

/** How far `t` may be from now, in milliseconds, so a captured request cannot be replayed later. */
export const defaultWebhookTolerance = 5 * 60_000;

/**
 * True when one of the signatures in `X-Hyppot-Signature: t=<unix seconds>,v1=<hex>[,v1=…]` is the HMAC-SHA256 of
 * `t.body` with the secret and `t` is recent, as HyppotWebhookSignature.IsValid.
 */
export function verifyWebhookSignature(
  header: string | null | undefined,
  body: string,
  secret: string,
  options: { now?: number; tolerance?: number } = {},
): boolean {
  if (!header || !secret) return false;

  let timestamp: number | undefined;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't' && /^\d{1,15}$/.test(value)) timestamp = Number(value);
    else if (key === 'v1') signatures.push(value);
  }

  if (timestamp === undefined || signatures.length === 0) return false;
  const ageMs = Math.abs((options.now ?? Date.now()) - timestamp * 1000);
  if (ageMs > (options.tolerance ?? defaultWebhookTolerance)) return false;

  const expected = createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest();
  return signatures.some((signature) => {
    if (!/^(?:[0-9a-fA-F]{2})+$/.test(signature)) return false;
    const actual = Buffer.from(signature, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

/** A request with the body as received, or with `req.body` set to a Buffer or string by `express.raw`/`express.text`. */
export type WebhookRequest = IncomingMessage & { body?: unknown };

export type WebhookHandler = (req: WebhookRequest, res: ServerResponse) => Promise<void>;

const maxBodyBytes = 1024 * 1024;
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Hyppot retries a delivery with the same id for about 21 hours (ADR 0020).
const retentionMs = 24 * 60 * 60_000;
const pruneAbove = 10_000;

class TooLarge extends Error {}

async function readBody(req: WebhookRequest): Promise<string> {
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (typeof req.body === 'string') return req.body;
  if (req.body !== undefined || req.readableEnded) {
    throw new HyppotError('The webhook body was parsed before the handler or its Content-Type is not application/json; mount it with express.raw({ type: "application/json" })');
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > maxBodyBytes) throw new TooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseEvent(body: string): { id: string; type: string } | undefined {
  try {
    const event = JSON.parse(body);
    if (typeof event?.id === 'string' && guid.test(event.id) && typeof event.type === 'string') {
      return { id: event.id.toLowerCase(), type: event.type };
    }
  } catch {
    // Not JSON: refused below.
  }
  return undefined;
}

/**
 * Receives Hyppot webhooks: verifies the signature, ignores a delivery it has seen already and downloads the
 * definitions after a feature toggle or experiment change, instead of after the cache lifetime.
 */
export function createWebhookHandler(
  secret: string,
  refresh: () => Promise<unknown>,
  onError: (error: unknown) => void,
  now: () => number = Date.now,
): WebhookHandler {
  if (!secret) throw new HyppotError('The webhook secret is required');
  const seen = new Map<string, number>();

  const firstDelivery = (id: string) => {
    const at = now();
    if (seen.size > pruneAbove) {
      for (const [seenId, seenAt] of seen) if (at - seenAt > retentionMs) seen.delete(seenId);
    }
    if (seen.has(id)) return false;
    seen.set(id, at);
    return true;
  };

  const reply = (res: ServerResponse, status: number) => {
    res.statusCode = status;
    res.end();
  };

  return async (req, res) => {
    if (req.method !== 'POST') return reply(res, 405);

    let body: string;
    try {
      body = await readBody(req);
    } catch (error) {
      if (error instanceof TooLarge) return reply(res, 413);
      onError(error);
      return reply(res, 500);
    }

    const header = req.headers[webhookSignatureHeader.toLowerCase()];
    if (!verifyWebhookSignature(Array.isArray(header) ? header.join(',') : header, body, secret, { now: now() })) {
      return reply(res, 401);
    }
    const event = parseEvent(body);
    if (!event) return reply(res, 400);

    if (firstDelivery(event.id) && (event.type.startsWith('feature_toggle.') || event.type.startsWith('experiment.'))) {
      refresh().catch(onError);
    }
    reply(res, 204);
  };
}
