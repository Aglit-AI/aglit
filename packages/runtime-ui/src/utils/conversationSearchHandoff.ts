// Hands a chat search query from another control (the header search bar) to
// the Recent chats panel. A mounted panel gets the event; a panel that opens
// after the query was typed picks it up from the pending slot on mount.
let pendingQuery: string | null = null;

export function requestConversationSearch(query: string): void {
  pendingQuery = query;
  window.dispatchEvent(new CustomEvent('aglit:conversation-search', { detail: { query } }));
}

export function takePendingConversationSearch(): string | null {
  const query = pendingQuery;
  pendingQuery = null;
  return query;
}
