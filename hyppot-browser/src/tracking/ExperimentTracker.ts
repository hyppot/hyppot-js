import type { IExperimentConversionModel, IExperimentImpressionModel } from "@hyppot/types";
import { IRolloutTracker } from "./IExperimentTracker";
import { TrackingApiClient } from "./TrackingApiClient";
import { defaultEventQueueLimits, EventQueueLimits, getEventQueue, PersistentEventQueue, QueuedTrackingEvent } from "./PersistentEventQueue";
import { defaultEventQueueStorageKey } from "../HyppotConfiguration";

export class RolloutTracker implements IRolloutTracker {
  private readonly queue: PersistentEventQueue;

  constructor(
    private readonly apiClient: TrackingApiClient,
    storageKey = defaultEventQueueStorageKey,
    limits: EventQueueLimits = defaultEventQueueLimits
  ) {
    this.queue = getEventQueue(storageKey, event => this.dispatch(event), limits);
  }

  trackImpression(impression: IExperimentImpressionModel): Promise<void> {
    return this.queue.submit("impression", impression);
  }

  trackConversion(conversion: IExperimentConversionModel): Promise<void> {
    return this.queue.submit("conversion", conversion);
  }

  private dispatch(event: QueuedTrackingEvent): Promise<void> {
    if (event.kind === "impression") {
      return this.apiClient.trackImpression(event.payload as IExperimentImpressionModel);
    }

    return this.apiClient.trackConversion(event.payload as IExperimentConversionModel);
  }
}
