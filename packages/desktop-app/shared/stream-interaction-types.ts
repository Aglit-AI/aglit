export type StreamInteractionAction =
  | 'click'
  | 'doubleClick'
  | 'rightClick'
  | 'scroll'
  | 'type'
  | 'keyboard'
  | 'resize';

export type StreamInteractionTarget = 'browser' | 'desktop' | 'terminal' | 'agent' | 'other';

export interface StreamInteractionDefinition {
  /**
   * List of interaction actions supported by this stream.
   * Example: ['click', 'scroll', 'type']
   */
  actions: StreamInteractionAction[];
  /**
   * Logical surface the stream controls (helps inform UI copy).
   */
  target?: StreamInteractionTarget;
  /**
    * Indicates if the stream requires the originating window to keep focus.
    */
  requiresFocus?: boolean;
  /**
   * Optional contextual help text for clients.
   */
  helpText?: string;
  /**
   * Optional metadata bag for provider-specific context.
   */
  metadata?: Record<string, unknown>;
}
