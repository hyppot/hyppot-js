/** A request to Hyppot failed; `body` is the response text when the server sent one. */
export class HyppotError extends Error {
  constructor(message: string, readonly status?: number, readonly body?: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** The API key was refused, as HyppotAuthorizationException in .NET. */
export class HyppotAuthorizationError extends HyppotError {}

/** The server refused the request as invalid; `errors` maps a field to its messages. */
export class HyppotValidationError extends HyppotError {
  constructor(readonly errors: Record<string, string[]>, body?: string) {
    super(`Hyppot refused the request: ${Object.values(errors).flat().join(' ') || 'unknown error'}`, 400, body);
  }
}

/**
 * The server refused the request with 429 (rate limit) or 503 (tracking queue full), as HyppotRetryLaterException in .NET;
 * `retryAfter` is the wait it asked for, in milliseconds.
 */
export class HyppotRetryLaterError extends HyppotError {
  constructor(status: number, readonly retryAfter: number | undefined, body?: string) {
    super(`Hyppot asked to retry later: it returned ${status}`, status, body);
  }
}
