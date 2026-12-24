import { ExperimentApiClient } from "./ExperimentApiClient";
import { IRolloutStatusAccessor } from "./IRolloutStatusAccessor";
import { ICachedRolloutStatus } from "./ICachedRolloutStatus";
import type { UserAttributes } from "./UserAttributes";
import type { IVariantInstance } from "@hyppot/types";

export class SessionStorageRolloutStatusAccessor implements IRolloutStatusAccessor {
  private readonly apiClient: ExperimentApiClient;
  private static cachedData: { userId: string, attributesHash: string, data: string } | null = null;
  private static readonly segmentSeparator = ".";
  private commitGeneration = 0;
  private activeUserId: string | null = null;
  private activeAttributesHash: string;

  constructor(baseUrl: string, private experimentStatusKey: string, private readonly environment: string | null = null) {
    this.apiClient = new ExperimentApiClient(baseUrl, environment);
    this.activeAttributesHash = SessionStorageRolloutStatusAccessor.hashAttributes(null, environment);
  }

  /**
   * FNV-1a of the attributes with sorted keys and of the environment, so a change of either does not reuse the
   * stored result.
   */
  static hashAttributes(attributes: UserAttributes | null | undefined, environment: string | null = null): string {
    const entries = Object.keys(attributes ?? {}).sort().map(key => [key, attributes![key]]);
    const text = JSON.stringify(environment ? [environment, entries] : entries);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16);
  }

  downloadForUser(userId: string, attributes?: UserAttributes | null): Promise<void> {
    this.activate(userId, attributes);
    if (this.hasCachedDataForUser(userId)) {
        this.commitGeneration++;
        return Promise.resolve();
    }

    const sessionData = this.tryGetFromSessionStorage(userId);
    if (sessionData) {
      this.commitGeneration++;
      return Promise.resolve();
    }

    return this.fetchAndCommit(userId, attributes);
  }

  refreshForUser(userId: string, attributes?: UserAttributes | null): Promise<void> {
    this.activate(userId, attributes);
    return this.fetchAndCommit(userId, attributes);
  }

  private activate(userId: string, attributes: UserAttributes | null | undefined): void {
    this.activeUserId = userId;
    this.activeAttributesHash = SessionStorageRolloutStatusAccessor.hashAttributes(attributes, this.environment);
  }

  private fetchAndCommit(userId: string, attributes: UserAttributes | null | undefined): Promise<void> {
    const generation = ++this.commitGeneration;
    const attributesHash = this.activeAttributesHash;
    return this.apiClient.getForUser(userId, attributes)
      .then(data => {
        if (generation !== this.commitGeneration) {
          return;
        }

        SessionStorageRolloutStatusAccessor.cachedData = { userId, attributesHash, data };
        this.trySetInSessionStorage(this.encode(userId, attributesHash, data));
      })
      .catch(error => {
        console.error('Error downloading experiments:', error);
      });
  }

  get(): ICachedRolloutStatus {
    const fallback: ICachedRolloutStatus = { user: "", experiments: [], featureToggles: [] };

    // A result for other attributes is never reused, so a failed download after a change leaves no assignments.
    const cached = SessionStorageRolloutStatusAccessor.cachedData;
    if (cached && (this.activeUserId === null || this.hasCachedDataForUser(this.activeUserId))) {
      const { userId, data } = cached;
      const parts = data.split(SessionStorageRolloutStatusAccessor.segmentSeparator);
      if (parts.length < 2) {
        return fallback;
      }

      return {
        user: userId,
        experiments: this.decode<IVariantInstance[]>(parts[0]),
        featureToggles: this.decode<IVariantInstance[]>(parts[1])
      };
    }

    return this.tryGetFromSessionStorage(this.activeUserId ?? undefined) ?? fallback;
  }

  private tryGetFromSessionStorage(userId?: string): ICachedRolloutStatus | null {
    try {
      const storedData = window.sessionStorage?.getItem(this.experimentStatusKey);

      if (!storedData) {
        return null;
      }

      const parts = storedData.split(SessionStorageRolloutStatusAccessor.segmentSeparator);
      if (parts.length !== 4) {
        return null;
      }

      const storedUserId = atob(parts[0]);

      if (userId && (storedUserId !== userId || parts[1] !== this.activeAttributesHash)) {
        return null;
      }

      return {
        user: storedUserId,
        experiments: this.decode<IVariantInstance[]>(parts[2]),
        featureToggles: this.decode<IVariantInstance[]>(parts[3])
      };
    } catch {
      // Treat as no data if someone tampered with the session storage
      return null;
    }
  }

  private trySetInSessionStorage(data: string): void {
    try {
      if (window.sessionStorage) {
        window.sessionStorage.setItem(this.experimentStatusKey, data);
      }
    } catch {
      // Silently fail if session storage is not available
    }
  }

  private decode<T>(encoded: string): T {
    return JSON.parse(atob(encoded)) as T;
  }

  private encode(userId: string, attributesHash: string, data: string): string {
    const separator = SessionStorageRolloutStatusAccessor.segmentSeparator;
    return `${btoa(userId)}${separator}${attributesHash}${separator}${data}`;
  }

  private hasCachedDataForUser(userId: string): boolean {
    const cached = SessionStorageRolloutStatusAccessor.cachedData;
    return !!cached && cached.userId === userId && cached.attributesHash === this.activeAttributesHash;
  }
}
