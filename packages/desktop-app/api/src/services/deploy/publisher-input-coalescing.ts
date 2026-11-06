type PublisherInputRequest = { employeeId: string; sessionId: string };

// Coalescing is transport backpressure, never authorization. Keep each exact
// viewer/target and coordinate system in its own lane before the runtime checks it.
export const publisherInputCoalesceKey = (
  request: PublisherInputRequest,
  packet: Record<string, unknown>
): string | null => {
  if (packet.type !== 'move' && packet.type !== 'scroll') return null;
  return JSON.stringify([
    request.employeeId,
    request.sessionId,
    packet.type,
    packet.target,
    packet.coordinateSystem,
    packet.modifiers,
    ...(packet.type === 'scroll' ? [packet.x, packet.y] : []),
  ]);
};

export const coalescePublisherInput = (
  previous: Record<string, unknown> | undefined,
  packet: Record<string, unknown>
): Record<string, unknown> => {
  const result = { ...packet };
  if (previous && packet.type === 'scroll') {
    for (const axis of ['deltaX', 'deltaY']) {
      const before = previous[axis];
      const next = packet[axis];
      if (
        typeof before === 'number' &&
        Number.isFinite(before) &&
        (next === undefined || (typeof next === 'number' && Number.isFinite(next)))
      ) {
        const sum = before + (typeof next === 'number' ? next : 0);
        if (Number.isFinite(sum)) result[axis] = sum;
      }
    }
  }
  return result;
};
