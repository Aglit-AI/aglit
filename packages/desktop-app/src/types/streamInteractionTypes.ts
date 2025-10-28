// Re-export shared interaction capability types for client-side code
export type StreamInteractionAction =
  | 'click'
  | 'doubleClick'
  | 'rightClick'
  | 'scroll'
  | 'type'
  | 'keyboard'
  | 'hover'
  | 'resize';

export type StreamInteractionTarget = 'browser' | 'app' | 'desktop' | 'terminal' | 'agent' | 'other';

export interface StreamInteractionDefinition {
  actions: StreamInteractionAction[];
  target?: StreamInteractionTarget;
  requiresFocus?: boolean;
  helpText?: string;
  metadata?: Record<string, unknown>;
}
