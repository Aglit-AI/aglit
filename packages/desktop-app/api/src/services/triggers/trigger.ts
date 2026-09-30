/** A reusable condition that can wake a wait or start a future task. */
export interface Trigger {
  check(): Promise<TriggerState>;
}

export interface TriggerState {
  triggered: boolean;
  status: string;
}
