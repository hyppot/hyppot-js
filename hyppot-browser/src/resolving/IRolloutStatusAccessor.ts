import { ICachedRolloutStatus } from "./ICachedRolloutStatus";
import type { UserAttributes } from "./UserAttributes";

export interface IRolloutStatusAccessor {
  downloadForUser(userId: string, attributes?: UserAttributes | null): Promise<void>;
  refreshForUser(userId: string, attributes?: UserAttributes | null): Promise<void>;
  get(): ICachedRolloutStatus;
}
