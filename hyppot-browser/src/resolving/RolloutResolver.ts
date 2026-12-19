import { HyppotConfiguration } from "../HyppotConfiguration";
import { IRolloutTracker } from "../tracking/IExperimentTracker";
import { IRolloutResolver } from "./IRolloutResolver";
import { IRolloutStatusAccessor } from "./IRolloutStatusAccessor";
import { ResolvedVariant } from "./ResolvedVariant";
import type { IVariantInstance } from "@hyppot/types";
import type { UserAttributes } from "./UserAttributes";

export class RolloutResolver implements IRolloutResolver {
  private currentUser: string | null = null;
  private currentAttributes: UserAttributes | null;
  private _isReady = false;
  private _initializeGeneration = 0;
  private _experimentRefreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private _statusAccessor: IRolloutStatusAccessor, private _tracker: IRolloutTracker, private _config: HyppotConfiguration) {
    this.currentAttributes = _config.attributes;
  }

  public get isReady(): boolean {
    return this._isReady;
  }

  public async initialize(userId: string, attributes: UserAttributes | null = this.currentAttributes): Promise<void> {
    const generation = ++this._initializeGeneration;
    this._isReady = false;
    this.currentUser = userId;
    this.currentAttributes = attributes;
    this.stopExperimentRefresh();
    await this._statusAccessor.downloadForUser(userId, attributes);
    if (generation !== this._initializeGeneration) {
      return;
    }

    this._isReady = true;
    this.startExperimentRefresh();
  }

  public async setAttributes(attributes: UserAttributes | null): Promise<void> {
    this.currentAttributes = attributes;
    if (this.currentUser !== null) {
      await this.initialize(this.currentUser, attributes);
    }
  }

  public resolveExperiment(experimentId: string): ResolvedVariant | null {
    const instance = this.getAllExperiments().find((e: IVariantInstance) => e.rollout === experimentId);
    if (!instance) return null;
    this.autoTrack({ experiment: experimentId, variant: instance.variant });
    return new ResolvedVariant(instance);
  }

  public resolveFeatureToggle(featureToggleId: string): ResolvedVariant | null {
    const instance = this.getAllFeatureToggles().find((e: IVariantInstance) => e.rollout === featureToggleId);
    if (!instance) return null;
    // Only toggles that track conversions ask for exposures; reading the others never sends anything.
    if (instance.trackExposures) {
      this.autoTrack({ kind: 'featureToggle', experiment: featureToggleId, variant: instance.variant });
    }
    return new ResolvedVariant(instance);
  }

  private autoTrack(impression: { kind?: string; experiment: string; variant: string }): void {
    if (!this._config.autoTrackImpressions) return;
    this._tracker.trackImpression({ ...impression, eventDate: new Date(), user: this.currentUser ?? '' }).catch(() => {
      // The impression stays queued and is retried. Nothing awaits this promise.
    });
  }

  // todo: remove method. or document at least that this will not track impressions
  public resolveAll(): ResolvedVariant[] {
    return this.getAllExperiments().map(v => new ResolvedVariant(v));
  }

  private getAllExperiments(): IVariantInstance[] {
    const { user, experiments } = this._statusAccessor.get();

    if (this.currentUser !== null && user !== this.currentUser) {
      console.log(`WARNING: cached context is for different user as accessing`);
      this.initialize(this.currentUser);
    }

    return experiments;
  }

  private getAllFeatureToggles(): IVariantInstance[] {
    const { user, featureToggles } = this._statusAccessor.get();

    if (this.currentUser !== null && user !== this.currentUser) {
      console.log(`WARNING: cached context is for different user as accessing`);
      this.initialize(this.currentUser);
    }

    return featureToggles;
  }

  private startExperimentRefresh(): void {
    this.stopExperimentRefresh();
    const intervalMs = this._config.experimentRefreshIntervalMs;
    if (intervalMs == null || intervalMs <= 0 || typeof window === 'undefined') {
      return;
    }

    this._experimentRefreshTimer = setInterval(() => {
      const userId = this.currentUser;
      if (!userId) {
        return;
      }

      void this._statusAccessor.refreshForUser(userId, this.currentAttributes);
    }, intervalMs);
  }

  private stopExperimentRefresh(): void {
    if (this._experimentRefreshTimer !== null) {
      clearInterval(this._experimentRefreshTimer);
      this._experimentRefreshTimer = null;
    }
  }
}
