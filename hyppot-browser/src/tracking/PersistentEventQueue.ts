import type { IExperimentConversionModel, IExperimentImpressionModel } from "@hyppot/types";
import { ApiError } from "../api/ApiError";

// localStorage[eventQueueStorageKey] is a JSON array of QueuedTrackingEvent.
// Every tab of the origin reads and writes the same array, so a write merges
// with what is stored instead of replacing it.
export interface QueuedTrackingEvent {
  id: string;
  kind: "impression" | "conversion";
  payload: IExperimentImpressionModel | IExperimentConversionModel;
  queuedAt: number;
}

export interface EventQueueLimits {
  maxEvents: number;
  maxAgeMs: number;
}

export type EventSender = (event: QueuedTrackingEvent) => Promise<void>;

type TrackingPayload = IExperimentImpressionModel | IExperimentConversionModel;

interface Waiter {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

export const defaultEventQueueLimits: EventQueueLimits = {
  maxEvents: 500,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000
};

const INITIAL_RETRY_MS = 1000;
const MAX_RETRY_MS = 30 * 1000;
// A longer timer would fire at once, so a Retry-After past it would turn into a flood.
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;
// The longest wait scheduleRetry stores (Retry-After plus half of it at random). A
// later end is a broken value or a clock set back: cut to this it would never end,
// left as it is its timer would fire at once and spin, so it is ignored.
const MAX_HOLD_MS = MAX_RETRY_AFTER_MS * 1.5;
// Suffix of the storage key that keeps the end of a Retry-After wait, so the
// next pages and the other tabs wait too instead of sending at once.
const RETRY_AT_SUFFIX = "_RetryAt";
// Hyppot ignores a second impression of the same user in the same experiment
// within ImpressionLength (24 hours by default). An impression of the same
// user, experiment and variant inside this window, waiting or delivered by
// this page, is reused instead of sending another one, so re-renders neither
// fill the queue nor send requests the server would drop.
const IMPRESSION_COALESCE_MS = 30 * 60 * 1000;
const MAX_FORGOTTEN_IDS = 1000;
const MAX_DELIVERED_IMPRESSIONS = 1000;

const queues = new Map<string, PersistentEventQueue>();
let pageListenersBound = false;

export function getEventQueue(
  storageKey: string,
  send: EventSender,
  limits: EventQueueLimits = defaultEventQueueLimits
): PersistentEventQueue {
  let queue = queues.get(storageKey);
  if (!queue) {
    queue = new PersistentEventQueue(storageKey, send, limits);
    queues.set(storageKey, queue);
    bindPageListeners();
  } else {
    queue.configure(send, limits);
  }

  queue.recover();
  return queue;
}

function bindPageListeners(): void {
  if (pageListenersBound || typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return;
  }

  pageListenersBound = true;
  // When a page unloads, the browser rejects the promises of its keepalive
  // requests but still delivers them. Sending again on the next hide signal
  // (Chromium fires pagehide, then visibilitychange) would only post the same
  // events twice, so one send-all covers a hide until the page is shown again.
  let sentForThisHide = false;
  const recoverAll = () => {
    sentForThisHide = false;
    queues.forEach(queue => queue.recover());
  };
  const sendAllOnce = () => {
    if (sentForThisHide) {
      return;
    }
    sentForThisHide = true;
    queues.forEach(queue => queue.sendAllNow());
  };
  window.addEventListener("online", recoverAll);
  window.addEventListener("pageshow", recoverAll);
  window.addEventListener("pagehide", sendAllOnce);
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        sendAllOnce();
      } else {
        sentForThisHide = false;
      }
    });
  }
}

export class PersistentEventQueue {
  private events: QueuedTrackingEvent[];
  private readonly waiters = new Map<string, Waiter>();
  private readonly sending = new Set<string>();
  // Failed attempts per event on this page. The next attempt goes to the event
  // with the fewest failures, so one event the server keeps failing does not
  // hold back the events queued after it.
  private readonly failures = new Map<string, number>();
  // Ids this page delivered or dropped. A merge with storage must not bring them back.
  private readonly forgotten = new Set<string>();
  // Event time of the impressions this page delivered, by impressionKey.
  private readonly deliveredImpressions = new Map<string, number>();
  private readonly storageAvailable: boolean;
  private draining = false;
  private backoffMs = INITIAL_RETRY_MS;
  // End of the wait a 429 or 503 asked for (epoch ms).
  private retryAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly storageKey: string,
    private send: EventSender,
    private limits: EventQueueLimits
  ) {
    this.storageAvailable = hasLocalStorage();
    this.events = this.readStored();
    this.applyLimits();
  }

  configure(send: EventSender, limits: EventQueueLimits): void {
    this.send = send;
    this.limits = limits;
  }

  recover(): void {
    this.backoffMs = INITIAL_RETRY_MS;
    this.flushUnlessHeld();
  }

  submit(kind: QueuedTrackingEvent["kind"], payload: TrackingPayload): Promise<void> {
    const event = toQueued(kind, payload);
    let existing = this.events.find(item => item.id === event.id);
    if (!existing && kind === "impression" && !payload.deduplicationKey) {
      if (this.wasDelivered(event)) {
        return Promise.resolve();
      }
      existing = this.events.find(item => isSameImpression(item, event));
    }

    const id = existing ? existing.id : event.id;
    if (!existing) {
      this.events.push(event);
      this.applyLimits();
      if (!this.events.some(item => item.id === id)) {
        return Promise.reject(droppedError());
      }
    }

    const promise = this.waitFor(id);
    this.requestFlush();
    return promise;
  }

  /** Sends every waiting event now, in parallel, with keepalive. Used when the page is hidden or unloaded. */
  sendAllNow(): void {
    if (this.heldForMs() > 0) {
      return;
    }

    this.clearTimer();
    this.applyLimits();
    for (const event of this.events.slice()) {
      if (this.sending.has(event.id)) {
        continue;
      }

      this.sending.add(event.id);
      this.send(event).then(
        () => {
          this.sending.delete(event.id);
          this.delivered(event);
        },
        error => {
          this.sending.delete(event.id);
          this.failed(event.id, error);
          if (isRetryable(error) && !this.draining && this.timer === null) {
            this.scheduleRetry(error);
          }
        }
      );
    }
  }

  async flush(): Promise<void> {
    if (this.draining) {
      return;
    }

    this.draining = true;
    this.clearTimer();
    try {
      for (;;) {
        this.applyLimits();
        const next = this.pickNext();
        if (!next) {
          return;
        }

        this.sending.add(next.id);
        let error: unknown = null;
        let ok = false;
        try {
          await this.send(next);
          ok = true;
        } catch (caught) {
          error = caught;
        } finally {
          this.sending.delete(next.id);
        }

        if (ok) {
          this.delivered(next);
          continue;
        }

        this.failed(next.id, error);
        if (isRetryable(error)) {
          this.scheduleRetry(error);
          return;
        }
      }
    } catch {
      this.scheduleRetry();
    } finally {
      this.draining = false;
    }
  }

  private pickNext(): QueuedTrackingEvent | undefined {
    let next: QueuedTrackingEvent | undefined;
    let fewest = Number.POSITIVE_INFINITY;
    for (const event of this.events) {
      if (this.sending.has(event.id)) {
        continue;
      }
      const count = this.failures.get(event.id) ?? 0;
      if (count < fewest) {
        next = event;
        fewest = count;
      }
    }
    return next;
  }

  private requestFlush(): void {
    if (this.timer === null) {
      this.flushUnlessHeld();
    }
  }

  private flushUnlessHeld(): void {
    const hold = this.heldForMs();
    if (hold > 0) {
      this.startTimer(hold);
      return;
    }

    void this.flush();
  }

  private delivered(event: QueuedTrackingEvent): void {
    this.backoffMs = INITIAL_RETRY_MS;
    if (event.kind === "impression") {
      this.rememberDeliveredImpression(event);
    }
    this.forget(event.id);
    this.settle(event.id, null);
  }

  private wasDelivered(event: QueuedTrackingEvent): boolean {
    const time = this.deliveredImpressions.get(impressionKey(event));
    return time !== undefined && Math.abs(eventTime(event) - time) <= IMPRESSION_COALESCE_MS;
  }

  private rememberDeliveredImpression(event: QueuedTrackingEvent): void {
    const key = impressionKey(event);
    if (this.wasDelivered(event)) {
      return;
    }
    this.deliveredImpressions.delete(key);
    this.deliveredImpressions.set(key, eventTime(event));
    if (this.deliveredImpressions.size > MAX_DELIVERED_IMPRESSIONS) {
      const oldest = this.deliveredImpressions.keys().next().value;
      if (oldest !== undefined) {
        this.deliveredImpressions.delete(oldest);
      }
    }
  }

  private failed(id: string, error: unknown): void {
    if (isRetryable(error)) {
      this.failures.set(id, (this.failures.get(id) ?? 0) + 1);
    } else {
      this.forget(id);
    }

    this.settle(id, error ?? new Error("Hyppot event was not accepted."));
  }

  private forget(id: string): void {
    this.events = this.events.filter(event => event.id !== id);
    this.failures.delete(id);
    this.remember(id);
    this.persist();
  }

  private remember(id: string): void {
    this.forgotten.add(id);
    if (this.forgotten.size > MAX_FORGOTTEN_IDS) {
      const oldest = this.forgotten.values().next().value;
      if (oldest !== undefined) {
        this.forgotten.delete(oldest);
      }
    }
  }

  private applyLimits(): void {
    const kept = trim(this.events, this.limits, this.sending);
    const keptIds = new Set(kept.map(event => event.id));
    for (const event of this.events) {
      if (!keptIds.has(event.id)) {
        this.failures.delete(event.id);
        this.remember(event.id);
      }
    }

    this.events = kept;
    this.persist();
    for (const id of Array.from(this.waiters.keys())) {
      if (!keptIds.has(id) && !this.sending.has(id)) {
        this.settle(id, droppedError());
      }
    }
  }

  private persist(): void {
    if (!this.storageAvailable) {
      return;
    }

    try {
      const ownIds = new Set(this.events.map(event => event.id));
      const others = this.readStored()
        .filter(event => !ownIds.has(event.id) && !this.forgotten.has(event.id));
      const room = Math.max(0, this.limits.maxEvents - this.events.length);
      const othersKept = trim(others, { ...this.limits, maxEvents: room }, new Set());
      const merged = [...othersKept, ...this.events].sort((left, right) => left.queuedAt - right.queuedAt);
      localStorage.setItem(this.storageKey, JSON.stringify(merged));
    } catch {
      // Quota or a blocked write. The events stay in memory and the next write tries again.
    }
  }

  private readStored(): QueuedTrackingEvent[] {
    if (!this.storageAvailable) {
      return [];
    }

    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) {
        return [];
      }

      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return [];
      }

      const events: QueuedTrackingEvent[] = [];
      for (const item of parsed) {
        const event = parseEvent(item);
        if (event && !events.some(other => other.id === event.id)) {
          events.push(event);
        }
      }
      return events;
    } catch {
      return [];
    }
  }

  // Waits the backoff, or the Retry-After of a 429 or 503 when it is longer,
  // plus a random share of it, so pages refused together do not come back together.
  private scheduleRetry(error?: unknown): void {
    const asked = error instanceof ApiError && error.retryAfterMs ? Math.min(error.retryAfterMs, MAX_RETRY_AFTER_MS) : 0;
    const base = Math.max(this.backoffMs, asked);
    const wait = base + Math.random() * base / 2;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_RETRY_MS);
    if (asked > 0) {
      this.holdUntil(Date.now() + wait);
    }
    this.startTimer(wait);
  }

  private startTimer(ms: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.requestFlush();
    }, ms);
  }

  private holdUntil(time: number): void {
    this.retryAt = time;
    if (!this.storageAvailable) {
      return;
    }

    try {
      localStorage.setItem(this.storageKey + RETRY_AT_SUFFIX, String(Math.round(time)));
    } catch {
      // The wait still holds on this page.
    }
  }

  private heldForMs(): number {
    const now = Date.now();
    const left = (retryAt: number) => (retryAt - now <= MAX_HOLD_MS ? Math.max(0, retryAt - now) : 0);
    let held = left(this.retryAt);
    if (this.storageAvailable) {
      try {
        held = Math.max(held, left(Number(localStorage.getItem(this.storageKey + RETRY_AT_SUFFIX)) || 0));
      } catch {
        // Only the wait of this page is known.
      }
    }
    return held;
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private waitFor(id: string): Promise<void> {
    const pending = this.waiters.get(id);
    if (pending) {
      return pending.promise;
    }

    let resolveWaiter: () => void = () => undefined;
    let rejectWaiter: (error: unknown) => void = () => undefined;
    const promise = new Promise<void>((resolve, reject) => {
      resolveWaiter = resolve;
      rejectWaiter = reject;
    });
    this.waiters.set(id, { promise, resolve: resolveWaiter, reject: rejectWaiter });
    return promise;
  }

  private settle(id: string, error: unknown): void {
    const waiter = this.waiters.get(id);
    if (!waiter) {
      return;
    }

    this.waiters.delete(id);
    if (error === null) {
      waiter.resolve();
    } else {
      waiter.reject(error);
    }
  }
}

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null;
  } catch {
    return false;
  }
}

function droppedError(): Error {
  return new Error("Queued Hyppot event was dropped.");
}

function toQueued(kind: QueuedTrackingEvent["kind"], payload: TrackingPayload): QueuedTrackingEvent {
  const eventDate = payload.eventDate instanceof Date ? payload.eventDate.toISOString() : payload.eventDate;
  const id = payload.deduplicationKey ? payload.deduplicationKey : newId();
  return {
    id,
    kind,
    queuedAt: Date.now(),
    payload: {
      ...payload,
      deduplicationKey: id,
      eventDate
    }
  };
}

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  return `hyppot-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function eventTime(event: QueuedTrackingEvent): number {
  const time = Date.parse(String(event.payload.eventDate));
  return Number.isNaN(time) ? event.queuedAt : time;
}

function impressionKey(event: QueuedTrackingEvent): string {
  const impression = event.payload as IExperimentImpressionModel;
  return JSON.stringify([impression.user, impression.kind ?? null, impression.experiment, impression.variant]);
}

function isSameImpression(queued: QueuedTrackingEvent, incoming: QueuedTrackingEvent): boolean {
  return queued.kind === "impression"
    && impressionKey(queued) === impressionKey(incoming)
    && Math.abs(eventTime(incoming) - eventTime(queued)) <= IMPRESSION_COALESCE_MS;
}

// Drops events older than maxAgeMs, then, past maxEvents, drops in this order:
// repeated impressions of the same user and experiment (newest first, the
// earliest one is what a conversion is attributed to), other impressions
// (oldest first), and conversions last (oldest first). Pinned events are kept.
function trim(events: QueuedTrackingEvent[], limits: EventQueueLimits, pinned: Set<string>): QueuedTrackingEvent[] {
  const now = Date.now();
  const fresh = events.filter(event => pinned.has(event.id) || now - event.queuedAt < limits.maxAgeMs);
  let excess = fresh.length - Math.max(0, limits.maxEvents);
  if (excess <= 0) {
    return fresh;
  }

  const seen = new Set<string>();
  const repeated: QueuedTrackingEvent[] = [];
  const impressions: QueuedTrackingEvent[] = [];
  const conversions: QueuedTrackingEvent[] = [];
  for (const event of fresh) {
    if (event.kind === "conversion") {
      conversions.push(event);
      continue;
    }

    const payload = event.payload as IExperimentImpressionModel;
    const key = `${payload.user}\u0000${payload.kind ?? ""}\u0000${payload.experiment}`;
    if (seen.has(key)) {
      repeated.push(event);
    } else {
      seen.add(key);
      impressions.push(event);
    }
  }

  const dropOrder = [...repeated.reverse(), ...impressions, ...conversions];
  const dropped = new Set<string>();
  for (const event of dropOrder) {
    if (excess <= 0) {
      break;
    }
    if (pinned.has(event.id)) {
      continue;
    }
    dropped.add(event.id);
    excess -= 1;
  }

  return fresh.filter(event => !dropped.has(event.id));
}

function isRetryable(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }

  return true;
}

function parseEvent(value: unknown): QueuedTrackingEvent | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const record = value as Record<string, unknown>;
  const kind = record.kind;
  const payload = record.payload;
  if ((kind !== "impression" && kind !== "conversion") || !payload || typeof payload !== "object") {
    return null;
  }

  const body = payload as TrackingPayload;
  const idFromRecord = typeof record.id === "string" ? record.id : "";
  const id = idFromRecord || (typeof body.deduplicationKey === "string" ? body.deduplicationKey : "");
  if (!id) {
    return null;
  }

  const queuedAt = typeof record.queuedAt === "number" ? record.queuedAt : Date.now();
  return {
    id,
    kind,
    queuedAt,
    payload: {
      ...body,
      deduplicationKey: id
    }
  };
}
