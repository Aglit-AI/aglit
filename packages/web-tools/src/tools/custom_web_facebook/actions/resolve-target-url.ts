type FacebookAction =
  | 'open'
  | 'view_timeline'
  | 'list_friends'
  | 'search_people'
  | 'open_profile'
  | 'view_messages'
  | 'send_message';

type InputLike = {
  action: FacebookAction;
  query?: string;
  recipientName?: string;
  recipientProfileUrl?: string;
  threadUrl?: string;
  messageText?: string;
};

type BuildSearchPeopleUrl = (query: string) => string;

export const resolveTargetUrl = (
  input: InputLike,
  baseUrl: string,
  timelineUrl: string,
  friendsUrl: string,
  messagesUrl: string,
  buildSearchPeopleUrl: BuildSearchPeopleUrl
): string => {
  if (input.action === 'view_timeline') return timelineUrl;
  if (input.action === 'list_friends') return friendsUrl;
  if (input.action === 'view_messages') return input.threadUrl || messagesUrl;
  if (input.action === 'search_people') {
    if (!input.query) throw new Error('query is required for search_people action.');
    return buildSearchPeopleUrl(input.query);
  }
  if (input.action === 'open_profile') {
    if (input.recipientProfileUrl) return input.recipientProfileUrl;
    if (input.recipientName) return buildSearchPeopleUrl(input.recipientName);
    throw new Error('recipientProfileUrl or recipientName is required for open_profile action.');
  }
  if (input.action === 'send_message') {
    if (!input.messageText) throw new Error('messageText is required for send_message action.');
    if (input.threadUrl) return input.threadUrl;
    if (input.recipientProfileUrl) return input.recipientProfileUrl;
    return messagesUrl;
  }
  return baseUrl;
};
