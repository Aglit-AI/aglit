export const MAX_BROWSER_TABS = 4;
export const MAX_BROWSER_HISTORY = 100;
export const MAX_BROWSER_BOOKMARKS = 100;
export type BrowserSavedTab = { id: string; url: string; title: string };
export type BrowserBookmark = { url: string; title: string };
export type BrowserVisit = BrowserBookmark & { visitedAt: number };
export type BrowserSnapshot = { version: 1; tabs: BrowserSavedTab[]; activeId: string; bookmarks: BrowserBookmark[]; history: BrowserVisit[] };
export type BrowserPersistence = { profileId: string; load(): Promise<unknown>; save(snapshot: BrowserSnapshot): Promise<void> };

/** These are app-owned browser records, never an authorization capability. */
export function savedBrowserURL(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value === '') return '';
  try {
    const url = new URL(value);
    if (url.username || url.password || !url.hostname) return null;
    if (url.protocol !== 'https:' && url.protocol !== 'http:' && !(url.protocol === 'aglit-workspace:' && url.hostname === 'preview')) return null;
    // Do not restore one-time sign-in responses or save bearer values in history.
    const sensitive = /^(code|access_token|id_token|refresh_token|token|samlresponse|session_token)$/i;
    let hasSensitiveValue = false;
    url.searchParams.forEach((_, key) => { if (sensitive.test(key)) hasSensitiveValue = true; });
    if (hasSensitiveValue) return null;
    if (/(?:^#|[&?])(access_token|id_token|refresh_token|token|code)=/i.test(url.hash)) return null;
    return url.href;
  } catch { return null; }
}

export function browserPageTitle(url: string, title: string): string {
  const text = title.trim().slice(0, 256);
  if (text) return text;
  try { return new URL(url).hostname; } catch { return 'New tab'; }
}

export function readBrowserSnapshot(value: unknown): BrowserSnapshot | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Saved browser data could not be read');
  const item = value as Record<string, unknown>;
  if (item.version !== 1 || Object.keys(item).sort().join(',') !== 'activeId,bookmarks,history,tabs,version' ||
      !Array.isArray(item.tabs) || !item.tabs.length || item.tabs.length > MAX_BROWSER_TABS ||
      !Array.isArray(item.bookmarks) || item.bookmarks.length > MAX_BROWSER_BOOKMARKS ||
      !Array.isArray(item.history) || item.history.length > MAX_BROWSER_HISTORY) throw new Error('Saved browser data could not be read');
  const tabs = item.tabs.map(tab => {
    if (!tab || typeof tab !== 'object' || Object.keys(tab).sort().join(',') !== 'id,title,url' ||
        typeof tab.id !== 'string' || !/^tab-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(tab.id) ||
        typeof tab.title !== 'string' || tab.title.length > 256 || savedBrowserURL(tab.url) === null) throw new Error('Saved browser tabs could not be read');
    return { id: tab.id, url: savedBrowserURL(tab.url)!, title: tab.title };
  });
  if (new Set(tabs.map(tab => tab.id)).size !== tabs.length || !tabs.some(tab => tab.id === item.activeId)) throw new Error('Saved browser tabs could not be read');
  const site = (record: unknown, visit: boolean) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Saved browser library could not be read');
    const data = record as Record<string, unknown>;
    if (Object.keys(data).sort().join(',') !== (visit ? 'title,url,visitedAt' : 'title,url') ||
        typeof data.title !== 'string' || data.title.length > 256 || !savedBrowserURL(data.url) ||
        (visit && (typeof data.visitedAt !== 'number' || !Number.isSafeInteger(data.visitedAt) || data.visitedAt < 0))) throw new Error('Saved browser library could not be read');
    return { url: savedBrowserURL(data.url)!, title: data.title, ...(visit ? { visitedAt: data.visitedAt as number } : {}) };
  };
  return { version: 1, tabs, activeId: item.activeId as string,
    bookmarks: item.bookmarks.map(record => site(record, false)),
    history: item.history.map(record => site(record, true) as BrowserVisit) };
}

export function browserAddressURL(input: string, websiteURL: (value: string) => string): string {
  const text = input.trim();
  if (!text) throw new Error('Enter a website or search');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || (!/\s/.test(text) && (text.includes('.') || /^(localhost|127\.0\.0\.1)(:|\/|$)/.test(text)))) return websiteURL(text);
  return websiteURL('https://duckduckgo.com/?q=' + encodeURIComponent(text));
}

export function browserLoadError(error: string): { title: string; detail: string } {
  if (/hostname|host.*not.*found|name.*not.*resolved|ERR_NAME_NOT_RESOLVED/i.test(error)) return { title: 'Website not found', detail: 'Check the address and try again.' };
  if (/offline|internet connection|not connected|ERR_INTERNET_DISCONNECTED/i.test(error)) return { title: 'You’re offline', detail: 'Check your connection and try again.' };
  if (/timed out|timeout|ERR_CONNECTION_TIMED_OUT/i.test(error)) return { title: 'This website took too long', detail: 'Try again in a moment.' };
  return { title: 'Couldn’t open this page', detail: error.slice(0, 240) || 'Please try again.' };
}
