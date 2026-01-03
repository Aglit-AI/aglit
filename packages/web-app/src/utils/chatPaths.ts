type ChatPathOptions = {
  sessionId?: string | null;
  context?: string | null;
  examplePhraseFilter?: string | string[] | null;
  mode?: 'text' | 'voice' | null;
  scenarioId?: string | null;
};

const normalizeChatOptions = (sessionIdOrOptions?: string | ChatPathOptions): ChatPathOptions => {
  if (!sessionIdOrOptions) {
    return {};
  }
  if (typeof sessionIdOrOptions === 'string') {
    return { sessionId: sessionIdOrOptions };
  }
  return sessionIdOrOptions;
};

const appendContextParams = (params: URLSearchParams, options: ChatPathOptions) => {
  const { context, examplePhraseFilter, mode, scenarioId } = options;
  if (typeof context === 'string' && context.trim().length > 0) {
    params.set('context', context.trim());
  }
  if (mode === 'voice' || mode === 'text') {
    params.set('mode', mode);
  }
  if (typeof scenarioId === 'string' && scenarioId.trim()) {
    params.set('scenarioId', scenarioId.trim());
  }
  if (!examplePhraseFilter) {
    return;
  }
  const filters = Array.isArray(examplePhraseFilter) ? examplePhraseFilter : [examplePhraseFilter];
  filters
    .map(filter => (typeof filter === 'string' ? filter.trim() : ''))
    .filter(Boolean)
    .forEach(filter => params.append('examplePhraseFilter', filter));
};

export const buildUserChatPath = (
  agentId: string,
  sessionIdOrOptions?: string | ChatPathOptions
): string => {
  const encodedAgent = encodeURIComponent(agentId);
  const options = normalizeChatOptions(sessionIdOrOptions);
  const params = new URLSearchParams();

  if (options.sessionId && options.sessionId.trim().length > 0) {
    params.set('sessionId', options.sessionId.trim());
  }

  appendContextParams(params, options);

  const basePath = `/agents/${encodedAgent}/chats`;
  if (params.has('sessionId')) {
    const sessionId = params.get('sessionId');
    params.delete('sessionId');
    const remaining = params.toString();
    const suffix = remaining ? `?${remaining}` : '';
    return `${basePath}/${encodeURIComponent(sessionId as string)}${suffix}`;
  }

  const queryString = params.toString();
  return queryString ? `${basePath}?${queryString}` : basePath;
};

export const buildUserChatUrl = (
  agentId: string,
  options?: ChatPathOptions & { origin?: string }
): string => {
  const { origin, ...pathOptions } = options ?? {};
  const path = buildUserChatPath(agentId, pathOptions);
  if (origin) {
    return `${origin.replace(/\/$/, '')}${path}`;
  }
  return path;
};
