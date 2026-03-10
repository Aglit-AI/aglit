type GoogleCalendarAction =
  | 'open'
  | 'view_day'
  | 'view_week'
  | 'view_month'
  | 'search_events'
  | 'create_event'
  | 'switch_account';

type InputLike = {
  action: GoogleCalendarAction;
  query?: string;
  accountIndex: number;
};

type BuildBaseUrl = (accountIndex: number) => string;

export const resolveTargetUrl = (input: InputLike, buildBaseUrl: BuildBaseUrl): string => {
  const baseUrl = buildBaseUrl(input.accountIndex);
  if (input.action === 'view_day') return `${baseUrl}/day`;
  if (input.action === 'view_week') return `${baseUrl}/week`;
  if (input.action === 'view_month') return `${baseUrl}/month`;
  if (input.action === 'search_events') {
    if (!input.query) throw new Error('query is required for search_events action.');
    return `${baseUrl}/search?q=${encodeURIComponent(input.query)}`;
  }
  if (input.action === 'create_event') return `${baseUrl}/eventedit`;
  if (input.action === 'switch_account') {
    return `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(baseUrl)}`;
  }
  return baseUrl;
};
