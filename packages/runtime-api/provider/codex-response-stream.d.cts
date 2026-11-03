/** Native assistant messages are cards; only native reasoning items are thoughts. */
export type CodexResponseEvent =
  | { type: 'text_delta'; delta: string; id?: string }
  | { type: 'message'; id: string; text: string; phase?: string; threadId?: string; turnId?: string }
  | { type: 'reasoning'; id: string; text: string };
export function projectCodexResponse(message: unknown): CodexResponseEvent[];
