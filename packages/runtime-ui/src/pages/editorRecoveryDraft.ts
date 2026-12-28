import type { TextVersion } from './reconciledText';

export type RecoveryDraft = { base: TextVersion; text: string; savedAt: number };

// Opt-in, scoped to this tab and conversation. Never restore into a different
// path, auto-submit restored content, or use stored data as a write grant.
export function draftKey(employee: string | null | undefined, session: string | null | undefined, path: string) {
  return employee && session && path ? 'aglit.editor.v1:' + JSON.stringify([employee, session, path]) : '';
}

export function loadDraft(key: string, path: string): RecoveryDraft | null {
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const data = JSON.parse(raw) as RecoveryDraft;
    if (data.base?.path !== path || typeof data.text !== 'string' || typeof data.base.text !== 'string' ||
        typeof data.base.crlf !== 'boolean' || !/^[a-f0-9]{64}$/.test(data.base.sha) ||
        !Number.isFinite(data.savedAt) || data.savedAt < Date.now() - 86400000) {
      sessionStorage.removeItem(key);
      return null;
    }
    return data;
  } catch { return null; }
}

export function rememberDraft(key: string, value: RecoveryDraft | null) {
  if (!key) return false;
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
    return true;
  } catch { return false; }
}
