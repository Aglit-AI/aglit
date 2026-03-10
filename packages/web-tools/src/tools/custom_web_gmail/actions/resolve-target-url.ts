type GmailAction =
  | 'open'
  | 'open_inbox'
  | 'open_sent'
  | 'open_drafts'
  | 'open_starred'
  | 'compose'
  | 'compose_email'
  | 'send_email'
  | 'attach_file'
  | 'list_messages'
  | 'search'
  | 'search_messages'
  | 'read_thread'
  | 'draft_reply'
  | 'switch_account'
  | 'google_login_assist'
  | 'login_with_email';

type InputLike = {
  action: GmailAction;
  query?: string;
  continueUrl?: string;
  loginEmail?: string;
  windowId?: string;
};

export const resolveTargetUrl = (input: InputLike, baseUrl: string): string => {
  const loginContinueUrl = input.continueUrl || `${baseUrl}/#inbox`;
  if (
    input.action === 'open' ||
    input.action === 'open_inbox' ||
    input.action === 'list_messages'
  ) {
    return `${baseUrl}/#inbox`;
  }
  if (input.action === 'open_sent') return `${baseUrl}/#sent`;
  if (input.action === 'open_drafts') return `${baseUrl}/#drafts`;
  if (input.action === 'open_starred') return `${baseUrl}/#starred`;
  if (
    input.action === 'compose' ||
    input.action === 'compose_email' ||
    input.action === 'send_email' ||
    input.action === 'attach_file' ||
    input.action === 'draft_reply'
  ) {
    return `${baseUrl}/#compose`;
  }
  if (
    input.action === 'search' ||
    input.action === 'search_messages' ||
    input.action === 'read_thread'
  ) {
    if (!input.query) throw new Error('query is required for search action.');
    return `${baseUrl}/#search/${encodeURIComponent(input.query)}`;
  }
  if (input.action === 'switch_account') {
    return `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(`${baseUrl}/#inbox`)}`;
  }
  if (input.action === 'google_login_assist') {
    return input.loginEmail
      ? `https://accounts.google.com/signin/v2/identifier?continue=${encodeURIComponent(loginContinueUrl)}`
      : `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(loginContinueUrl)}`;
  }
  if (input.action === 'login_with_email' && !input.windowId) {
    return `https://accounts.google.com/signin/v2/identifier?continue=${encodeURIComponent(loginContinueUrl)}`;
  }
  return `${baseUrl}/#inbox`;
};
