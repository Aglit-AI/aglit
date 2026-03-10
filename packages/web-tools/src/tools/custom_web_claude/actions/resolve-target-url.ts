type ClaudeAction =
  | 'open'
  | 'ask'
  | 'search_conversations'
  | 'new_chat'
  | 'open_settings'
  | 'google_login_assist';

export const resolveTargetUrl = (
  action: ClaudeAction,
  baseUrl: string,
  loginUrl: string
): string => {
  if (action === 'open_settings') return `${baseUrl}/settings`;
  if (action === 'google_login_assist') return loginUrl;
  return `${baseUrl}/new`;
};
