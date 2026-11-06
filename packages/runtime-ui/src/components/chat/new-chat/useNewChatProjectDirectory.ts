import { useCallback, useState } from 'react';

const key = (scope: string) => `aglit.new-chat.project:${scope}`;
const read = (scope: string): string | null => {
  try { return localStorage.getItem(key(scope)); } catch { return null; }
};
const readProjects = (scope: string): string[] => {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key(scope) + ':projects') ?? '[]');
    const saved = Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096).slice(0, 20) : [];
    const selected = read(scope);
    return [...new Set([...(selected ? [selected] : []), ...saved])].slice(0, 20);
  } catch { const selected = read(scope); return selected ? [selected] : []; }
};
export function useNewChatProjectDirectory(scope: string) {
  const [selection, setSelection] = useState(() => ({ scope, path: read(scope), projects: readProjects(scope) }));
  const path = selection.scope === scope ? selection.path : read(scope);
  const projects = selection.scope === scope ? selection.projects : readProjects(scope);
  const select = useCallback((next: string) => {
    const projects = [next, ...readProjects(scope).filter(path => path !== next)].slice(0, 20);
    setSelection({ scope, path: next, projects });
    try { localStorage.setItem(key(scope), next); localStorage.setItem(key(scope) + ':projects', JSON.stringify(projects)); } catch { /* Session selection still works without browser storage. */ }
  }, [scope]);
  return [path, select, projects] as const;
}
