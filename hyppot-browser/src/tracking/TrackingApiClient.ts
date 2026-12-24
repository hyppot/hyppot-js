import { ApiClientBase } from "../api/ApiClientBase";
import type { IExperimentConversionModel, IExperimentImpressionModel } from "@hyppot/types";

export class TrackingApiClient extends ApiClientBase {
    constructor(baseUrl: string, environment: string | null, private readonly timeoutMs: number | null = null) {
        super(baseUrl, environment);
    }

    async trackImpression(impression: IExperimentImpressionModel): Promise<void> {
        return this.postForStatus(`track/impression`, impression, this.timeoutMs);
    }

    async trackConversion(conversion: IExperimentConversionModel): Promise<void> {
        return this.postForStatus(`track/conversion`, conversion, this.timeoutMs);
    }
}
