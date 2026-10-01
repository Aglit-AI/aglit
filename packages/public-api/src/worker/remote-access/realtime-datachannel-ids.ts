export const parseCloudflareRealtimeDataChannelId = (raw: unknown): number | null => {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 65_534) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65_534) {
      return parsed;
    }
  }
  return null;
};

export const findExistingRemoteRealtimeDataChannel = ({
  dataChannels,
  sourceSessionId,
  dataChannelName,
}: {
  dataChannels?: Array<Record<string, unknown>>;
  sourceSessionId: string;
  dataChannelName: string;
}): Record<string, unknown> | null => {
  for (const channel of dataChannels ?? []) {
    if (
      channel.location === 'remote' &&
      channel.sessionId === sourceSessionId &&
      channel.dataChannelName === dataChannelName &&
      parseCloudflareRealtimeDataChannelId(channel.id) !== null
    ) {
      return channel;
    }
  }
  return null;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export const resolveCloudflareRealtimeAddedDataChannels = ({
  requestedChannels,
  providerChannels,
  existingChannels,
}: {
  requestedChannels: Array<Record<string, unknown>>;
  providerChannels: unknown[];
  existingChannels?: Array<Record<string, unknown>>;
}): Array<Record<string, unknown>> => {
  const providerRecords = providerChannels
    .map(asRecord)
    .filter((value): value is Record<string, unknown> => value !== null);
  return requestedChannels.flatMap((requestedChannel, index) => {
    const requestedName =
      typeof requestedChannel.dataChannelName === 'string' ? requestedChannel.dataChannelName : '';
    const matchesSource = (candidate: Record<string, unknown>) =>
      candidate.dataChannelName === requestedName &&
      (candidate.sessionId ?? null) === (requestedChannel.sessionId ?? null) &&
      (!candidate.location || candidate.location === requestedChannel.location);
    // Named results can be reordered or partial. Never assign another source's numeric ID.
    const indexed = providerRecords[index];
    const providerChannel =
      providerRecords.find(matchesSource) ??
      (indexed && !indexed.dataChannelName && !indexed.sessionId && !indexed.location
        ? indexed
        : null);
    const providerError =
      typeof providerChannel?.errorCode === 'string' ? providerChannel.errorCode : '';
    const duplicate =
      providerError === 'repeated_local_track_error' || providerError === 'already_exists';
    if (providerError && !duplicate) return [];
    const providerId = parseCloudflareRealtimeDataChannelId(providerChannel?.id);
    if (providerId !== null) {
      return [
        {
          ...(providerChannel ?? {}),
          ...requestedChannel,
          id: providerId,
        },
      ];
    }
    const sourceSessionId =
      typeof requestedChannel.sessionId === 'string' ? requestedChannel.sessionId : '';
    const existing =
      sourceSessionId && requestedName
        ? findExistingRemoteRealtimeDataChannel({
            dataChannels: existingChannels,
            sourceSessionId,
            dataChannelName: requestedName,
          })
        : null;
    const existingId = parseCloudflareRealtimeDataChannelId(existing?.id);
    if (existing && existingId !== null) {
      return [
        {
          ...existing,
          ...requestedChannel,
          id: existingId,
        },
      ];
    }
    return [];
  });
};

/**
 * A timed-out allocation can succeed at the SFU without reaching our record.
 * Recover only a uniquely identified, live allocation on this exact session.
 */
export const resolveCloudflareRealtimeInspectedDataChannels = ({
  requestedChannels,
  sessionChannels,
}: {
  requestedChannels: Array<Record<string, unknown>>;
  sessionChannels: unknown[];
}): Array<Record<string, unknown>> => {
  const records = sessionChannels
    .map(asRecord)
    .filter((value): value is Record<string, unknown> => value !== null);
  return requestedChannels.flatMap(requested => {
    const candidates = records.filter(
      candidate =>
        candidate.location === requested.location &&
        candidate.dataChannelName === requested.dataChannelName &&
        (candidate.sessionId ?? null) === (requested.sessionId ?? null) &&
        (candidate.status === 'active' || candidate.status === 'initializing') &&
        parseCloudflareRealtimeDataChannelId(candidate.id) !== null
    );
    if (candidates.length !== 1) return [];
    return [
      {
        ...candidates[0],
        ...requested,
        id: parseCloudflareRealtimeDataChannelId(candidates[0].id)!,
      },
    ];
  });
};

const dataChannelSourceKey = (channel: Record<string, unknown>): string | null => {
  const location = typeof channel.location === 'string' ? channel.location : '';
  const sessionId = typeof channel.sessionId === 'string' ? channel.sessionId : '';
  const name = typeof channel.dataChannelName === 'string' ? channel.dataChannelName : '';
  return location && name ? `${location}\u001f${sessionId}\u001f${name}` : null;
};

export const mergeCloudflareRealtimeDataChannels = (
  existing: Array<Record<string, unknown>> | undefined,
  incoming: Array<Record<string, unknown>>
): Array<Record<string, unknown>> => {
  const merged = [...(existing ?? [])];
  for (const channel of incoming) {
    const id = typeof channel.id === 'number' ? channel.id : null;
    const sourceKey = dataChannelSourceKey(channel);
    for (let index = merged.length - 1; index >= 0; index -= 1) {
      const candidate = merged[index];
      const sameId = id !== null && candidate?.id === id;
      const sameSource = sourceKey !== null && dataChannelSourceKey(candidate) === sourceKey;
      if (sameId || sameSource) merged.splice(index, 1);
    }
    merged.push(channel);
  }
  return merged;
};
