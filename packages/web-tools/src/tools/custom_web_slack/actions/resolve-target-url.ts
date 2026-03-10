type SlackAction = 'open' | 'open_workspace' | 'open_channel' | 'search';

type SlackInputLike = {
  action: SlackAction;
  workspaceId?: string;
  channelId?: string;
  query?: string;
};

type BuildSearchUrl = (workspaceId: string | undefined, query: string) => string;
type BuildChannelUrl = (workspaceId: string, channelId: string) => string;

export const resolveTargetUrl = (
  input: SlackInputLike,
  baseUrl: string,
  buildSearchUrl: BuildSearchUrl,
  buildChannelUrl: BuildChannelUrl
): string => {
  if (input.action === 'open_workspace') {
    if (!input.workspaceId) throw new Error('workspaceId is required for open_workspace action.');
    return `${baseUrl}/${input.workspaceId}`;
  }
  if (input.action === 'open_channel') {
    if (!input.workspaceId || !input.channelId) {
      throw new Error('workspaceId and channelId are required for open_channel action.');
    }
    return buildChannelUrl(input.workspaceId, input.channelId);
  }
  if (input.action === 'search') {
    if (!input.query) throw new Error('query is required for search action.');
    return buildSearchUrl(input.workspaceId, input.query);
  }
  return baseUrl;
};
