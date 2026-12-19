import { ApiClientBase } from "../api/ApiClientBase";
import type { UserAttributes } from "./UserAttributes";

export class ExperimentApiClient extends ApiClientBase {
  constructor(baseUrl: string) {
    super(baseUrl);
  }

  getForUser(userId: string, attributes?: UserAttributes | null): Promise<string> {
    // Attributes go in the body: URLs end up in logs and have a length limit.
    return attributes && Object.keys(attributes).length > 0
      ? super.postPlain("", { userId, attributes })
      : super.getPlain(`?userId=${encodeURIComponent(userId)}`);
  }
}

