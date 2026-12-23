/**
 * Definitions kept in memory and refreshed in the background (ADR 0021): only the first read waits for a download;
 * an expired snapshot is still served while one refresh runs, and a failed refresh keeps the last known one.
 */
export class Snapshot<T> {
  private value?: T;
  private pending?: Promise<T>;
  private nextRefreshAt = 0;
  // A refresh started later wins, so a download that began before an invalidation cannot overwrite a newer one.
  private started = 0;
  private applied = 0;
  private failed = 0;

  constructor(
    private readonly load: () => Promise<T>,
    private readonly lifetimeMs: number,
    private readonly onError: (error: unknown) => void,
    private readonly now: () => number = Date.now,
  ) {}

  async get(): Promise<T> {
    if (this.value === undefined) return this.pending ?? this.refresh();
    if (!this.pending && this.now() >= this.nextRefreshAt) this.refresh().catch(this.onError);
    return this.value;
  }

  /** Downloads now, even when a refresh is already running, e.g. after a webhook announced a change. */
  refresh(): Promise<T> {
    const id = ++this.started;
    const download = this.load().then(
      (value) => {
        if (id > this.applied) {
          this.applied = id;
          this.value = value;
          // Begun before a refresh that failed, so it may miss the change that refresh was started for.
          this.nextRefreshAt = id > this.failed ? this.now() + this.lifetimeMs : this.retryAt();
        }
        return value;
      },
      (error) => {
        this.failed = Math.max(this.failed, id);
        if (id === this.started) this.nextRefreshAt = this.retryAt();
        throw error;
      },
    ).finally(() => {
      if (this.pending === download) this.pending = undefined;
    });
    this.pending = download;
    return download;
  }

  /** Drops the snapshot, so the next read waits for a new download; a download already running is not used. */
  clear(): void {
    this.value = undefined;
    this.pending = undefined;
    this.applied = this.started;
  }

  // Soon, rather than on every read while the server is down.
  private retryAt(): number {
    return this.now() + Math.min(this.lifetimeMs, 5_000);
  }
}
