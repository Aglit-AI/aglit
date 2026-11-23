/** A reusable condition that can wake a wait or start a future task. */
export interface Trigger {
  check(): Promise<TriggerState>;
  /**
   * Calls onChange whenever the watched state may have changed; resolves to a release.
   * A wait re-checks only on these signals. Triggers without it (cross-device runs,
   * which have no change feed here yet) are re-checked on a fixed interval instead.
   */
  subscribe?(onChange: () => void): Promise<() => void>;
}

export interface TriggerState {
  triggered: boolean;
  status: string;
}
