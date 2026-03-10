type LinkedinAction =
  | 'open'
  | 'search'
  | 'view_feed'
  | 'view_post'
  | 'make_post'
  | 'delete_post'
  | 'view_messages'
  | 'send_message'
  | 'google_login_assist';

type InputLike = {
  action: LinkedinAction;
  query?: string;
  threadUrl?: string;
  recipientProfileUrl?: string;
};

type BuildSearchUrl = (query: string) => string;
type BuildPostUrl = () => string | null;

export const resolveTargetUrl = (
  input: InputLike,
  baseUrl: string,
  loginUrl: string,
  buildSearchUrl: BuildSearchUrl,
  buildPostUrl: BuildPostUrl
): { targetUrl: string; shouldOpenMessageOverlay: boolean } => {
  if (input.action === 'search') {
    if (!input.query) throw new Error('query is required for search action.');
    return { targetUrl: buildSearchUrl(input.query), shouldOpenMessageOverlay: false };
  }
  if (input.action === 'view_feed' || input.action === 'make_post') {
    return { targetUrl: `${baseUrl}/feed/`, shouldOpenMessageOverlay: false };
  }
  if (input.action === 'view_post' || input.action === 'delete_post') {
    const postUrl = buildPostUrl();
    if (!postUrl) throw new Error('postUrl, postId, or postUrn is required for post actions.');
    return { targetUrl: postUrl, shouldOpenMessageOverlay: false };
  }
  if (input.action === 'view_messages') {
    return {
      targetUrl: input.threadUrl || `${baseUrl}/messaging/`,
      shouldOpenMessageOverlay: false,
    };
  }
  if (input.action === 'send_message') {
    if (input.threadUrl) return { targetUrl: input.threadUrl, shouldOpenMessageOverlay: false };
    if (input.recipientProfileUrl)
      return { targetUrl: input.recipientProfileUrl, shouldOpenMessageOverlay: true };
    return { targetUrl: `${baseUrl}/messaging/`, shouldOpenMessageOverlay: false };
  }
  if (input.action === 'google_login_assist') {
    return { targetUrl: loginUrl, shouldOpenMessageOverlay: false };
  }
  return { targetUrl: baseUrl, shouldOpenMessageOverlay: false };
};
