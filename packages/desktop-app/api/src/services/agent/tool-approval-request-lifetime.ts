type RequestEvents = {
  aborted?: boolean;
  once?(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
};
type ResponseEvents = {
  destroyed?: boolean;
  once?(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
};

/** A pending decision belongs to the original open tool request, not a later replay. */
export function createToolApprovalRequestLifetime(
  request: RequestEvents,
  response: ResponseEvents,
  onDisconnected: () => void
): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const disconnect = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    onDisconnected();
  };
  request.once?.('aborted', disconnect);
  response.once?.('close', disconnect);
  if (request.aborted || response.destroyed) disconnect();
  return {
    signal: controller.signal,
    dispose() {
      request.removeListener?.('aborted', disconnect);
      response.removeListener?.('close', disconnect);
    },
  };
}
