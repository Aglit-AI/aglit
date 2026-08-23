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
    const providerChannel =
      providerRecords[index] ??
      providerRecords.find(candidate => {
        return (
          requestedName.length > 0 &&
          candidate.dataChannelName === requestedName &&
          (candidate.sessionId ?? null) === (requestedChannel.sessionId ?? null)
        );
      }) ??
      null;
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
