import { ExperimentApiClient } from "./ExperimentApiClient";
import { IRolloutStatusAccessor } from "./IRolloutStatusAccessor";
import { ICachedRolloutStatus } from "./ICachedRolloutStatus";
import type { IVariantInstance } from "@hyppot/types";

export class SessionStorageRolloutStatusAccessor implements IRolloutStatusAccessor {
  private readonly apiClient: ExperimentApiClient;
  private static cachedData: { userId: string, data: string } | null = null;
  private static readonly segmentSeparator = ".";
  private commitGeneration = 0;
  private activeUserId: string | null = null;

  constructor(baseUrl: string, private experimentStatusKey: string) {
    this.apiClient = new ExperimentApiClient(baseUrl);
  }

  downloadForUser(userId: string): Promise<void> {
    this.activeUserId = userId;
    if (this.hasCachedDataForUser(userId)) {
        this.commitGeneration++;
        return Promise.resolve();
    }

    const sessionData = this.tryGetFromSessionStorage(userId);
    if (sessionData) {
      this.commitGeneration++;
      return Promise.resolve();
    }

    return this.fetchAndCommit(userId);
  }

  refreshForUser(userId: string): Promise<void> {
    this.activeUserId = userId;
    return this.fetchAndCommit(userId);
  }

  private fetchAndCommit(userId: string): Promise<void> {
    const generation = ++this.commitGeneration;
    return this.apiClient.getForUser(userId)
      .then(data => {
        if (generation !== this.commitGeneration) {
          return;
        }

        const encodedData = this.encode(userId, data);
        SessionStorageRolloutStatusAccessor.cachedData = { userId, data };
        this.trySetInSessionStorage(encodedData);
      })
      .catch(error => {
        console.error('Error downloading experiments:', error);
      });
  }

  get(): ICachedRolloutStatus {
    const fallback: ICachedRolloutStatus = { user: "", experiments: [], featureToggles: [] };

    if (SessionStorageRolloutStatusAccessor.cachedData) {
      const { userId, data } = SessionStorageRolloutStatusAccessor.cachedData;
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
      if (parts.length !== 3) {
        return null;
      }

      const storedUserId = atob(parts[0]);

      if (userId && storedUserId !== userId) {
        return null;
      }

      return {
        user: storedUserId,
        experiments: this.decode<IVariantInstance[]>(parts[1]),
        featureToggles: this.decode<IVariantInstance[]>(parts[2])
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

  private encode(userId: string, data: string): string {
    return `${btoa(userId)}${SessionStorageRolloutStatusAccessor.segmentSeparator}${data}`;
  }

  private hasCachedDataForUser(userId: string): boolean {
    return !!SessionStorageRolloutStatusAccessor.cachedData &&
      SessionStorageRolloutStatusAccessor.cachedData.userId === userId;
  }
}
