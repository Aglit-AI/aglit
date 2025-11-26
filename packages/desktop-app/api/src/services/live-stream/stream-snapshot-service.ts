export const sanitizeStreamId = (value: string): string =>
  value.replace(/[^a-zA-Z0-9_-]+/g, '_');

export interface TerminalStreamContext {
  streamId: string;
  title: string;
  metadata: Record<string, unknown>;
}

export const resolveTerminalStreamContext = (
  _sessionId: string,
  payloadData: any
): TerminalStreamContext | null => {
  if (!payloadData) {
    return null;
  }

  const rawMetadata =
    payloadData.metadata && typeof payloadData.metadata === 'object'
      ? { ...(payloadData.metadata as Record<string, unknown>) }
      : {};

  const metaRecord =
    payloadData._meta && typeof payloadData._meta === 'object'
      ? (payloadData._meta as Record<string, unknown>)
      : null;

  const resultRecord =
    payloadData.result && typeof payloadData.result === 'object'
      ? (payloadData.result as Record<string, unknown>)
      : null;

  const resultMetaRecord =
    resultRecord && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;

  const resultMetadataRecord =
    resultRecord && typeof resultRecord.metadata === 'object'
      ? (resultRecord.metadata as Record<string, unknown>)
      : null;

  const metadataSources: Record<string, unknown>[] = [rawMetadata];
  if (metaRecord) {
    metadataSources.push(metaRecord);
  }
  if (resultMetaRecord) {
    metadataSources.push(resultMetaRecord);
  }
  if (resultMetadataRecord) {
    metadataSources.push(resultMetadataRecord);
  }

  const toolName = typeof payloadData.toolName === 'string' ? payloadData.toolName : null;
  const normalizedToolName = (toolName ?? '').toLowerCase();
  const explicitTerminalId =
    typeof payloadData.terminalSessionId === 'string' ? payloadData.terminalSessionId.trim() : '';
  const metadataTerminalId =
    typeof rawMetadata.terminalSessionId === 'string'
      ? (rawMetadata.terminalSessionId as string).trim()
      : '';

  let terminalSessionId = explicitTerminalId || metadataTerminalId;

  const terminalRecords: Record<string, unknown>[] = [];
  const collectTerminalMetadata = (record: Record<string, unknown>) => {
    const candidate =
      record && typeof record.terminal === 'object'
        ? (record.terminal as Record<string, unknown>)
        : null;
    if (candidate) {
      terminalRecords.push(candidate);
    }

    const alternative =
      record && typeof record.terminalMetadata === 'object'
        ? (record.terminalMetadata as Record<string, unknown>)
        : null;
    if (alternative) {
      terminalRecords.push(alternative);
    }

    const candidateSessionId =
      typeof record.terminalId === 'string' && record.terminalId.trim().length > 0
        ? record.terminalId.trim()
        : typeof record.terminalSessionId === 'string' && record.terminalSessionId.trim().length > 0
          ? record.terminalSessionId.trim()
          : typeof record.sessionId === 'string' && record.sessionId.trim().length > 0
            ? record.sessionId.trim()
            : undefined;
    if (candidateSessionId && !terminalSessionId) {
      terminalSessionId = candidateSessionId;
    }
  };

  metadataSources.forEach(source => {
    collectTerminalMetadata(source);
  });

  terminalRecords.forEach(record => {
    const candidateSessionId =
      typeof record.terminalId === 'string' && record.terminalId.trim().length > 0
        ? record.terminalId.trim()
        : typeof record.terminalSessionId === 'string' && record.terminalSessionId.trim().length > 0
          ? record.terminalSessionId.trim()
          : typeof record.sessionId === 'string' && record.sessionId.trim().length > 0
            ? record.sessionId.trim()
            : undefined;
    if (candidateSessionId && !terminalSessionId) {
      terminalSessionId = candidateSessionId;
    }
  });

  const looksLikeTerminal =
    !!terminalSessionId ||
    terminalRecords.length > 0 ||
    normalizedToolName.includes('terminal') ||
    metadataSources.some(
      source => source.isTerminal === true || source.isTerminal === 'true'
    );

  if (!looksLikeTerminal) {
    return null;
  }

  if (!terminalSessionId || terminalSessionId.trim().length === 0) {
    return null;
  }

  const sanitizedTerminalId = sanitizeStreamId(terminalSessionId.trim());
  const streamId = sanitizedTerminalId;

  const title =
    (typeof rawMetadata.terminalTitle === 'string' && rawMetadata.terminalTitle.trim()) ||
    (typeof rawMetadata.terminalProfileName === 'string' &&
      rawMetadata.terminalProfileName.trim()) ||
    (typeof rawMetadata.title === 'string' && rawMetadata.title.trim()) ||
    'Terminal';

  const metadata: Record<string, unknown> = {};

  const mergeMetadata = (source: Record<string, unknown>) => {
    Object.entries(source).forEach(([key, value]) => {
      if (key === 'terminal' && value && typeof value === 'object') {
        const existingTerminal =
          metadata.terminal && typeof metadata.terminal === 'object'
            ? (metadata.terminal as Record<string, unknown>)
            : {};
        metadata.terminal = {
          ...existingTerminal,
          ...(value as Record<string, unknown>),
        };
        return;
      }

      if (metadata[key] === undefined) {
        metadata[key] = value;
      }
    });
  };

  metadataSources.forEach(source => {
    mergeMetadata(source);
  });

  terminalRecords.forEach(record => {
    mergeMetadata({ terminal: record });
  });

  metadata.streamSubtype = metadata.streamSubtype ?? 'terminal_log';
  if (terminalSessionId) {
    metadata.terminalSessionId = terminalSessionId;
  } else if (
    metadata.terminal &&
    typeof metadata.terminal === 'object' &&
    typeof (metadata.terminal as Record<string, unknown>).terminalId === 'string'
  ) {
    metadata.terminalSessionId = ((metadata.terminal as Record<string, unknown>).terminalId as string).trim();
  }
  if (sanitizedTerminalId) {
    metadata.terminalStreamId = sanitizedTerminalId;
  }
  metadata.isTerminalStream = true;
  if (typeof metadata.source !== 'string') {
    metadata.source = 'terminal';
  }
  if (typeof metadata.provider !== 'string') {
    metadata.provider = 'terminal';
  }

  return {
    streamId,
    title,
    metadata,
  };
};

export const extractTerminalText = (payloadData: any): string | null => {
  if (!payloadData) {
    return null;
  }

  if (typeof payloadData?.result === 'string') {
    return payloadData.result;
  }

  if (Array.isArray(payloadData?.result)) {
    return payloadData.result
      .map((item: any) => (item && typeof item.text === 'string' ? item.text : null))
      .filter(Boolean)
      .join('\n');
  }

  if (payloadData?.result && typeof payloadData.result === 'object') {
    const raw = payloadData.result as Record<string, any>;
    if (Array.isArray(raw.content)) {
      return raw.content
        .map((item: any) => (item && typeof item.text === 'string' ? item.text : null))
        .filter(Boolean)
        .join('\n');
    }
    if (typeof raw.output === 'string') {
      return raw.output;
    }
    if (typeof raw.stdout === 'string') {
      return raw.stdout;
    }
  }

  if (typeof payloadData?.error === 'string') {
    return payloadData.error;
  }

  return null;
};

export const StreamSnapshotService = {
  sanitizeStreamId,
  resolveTerminalStreamContext,
  extractTerminalText,
};
