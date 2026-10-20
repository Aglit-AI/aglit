export interface PublicUpdatePollEvent {
  package: 'desktop-app' | 'host-app';
  cycleId: string;
  trigger: 'startup' | 'interval' | 'manual';
  scheduledAt: number;
  startedAt: number;
  completedAt?: number;
  installedVersion: string;
  installedSourceCommit?: string | null;
  repository: string | null;
  outcome: 'started' | 'current' | 'available' | 'unavailable' | 'not-serving' | 'busy' | 'owner-unavailable';
  receiptVersion?: string;
  receiptSourceCommit?: string;
  receiptSha256?: string;
  httpStatus?: number;
}
export function writePublicUpdatePollEvent(profile: string, value: PublicUpdatePollEvent): Promise<void>;
