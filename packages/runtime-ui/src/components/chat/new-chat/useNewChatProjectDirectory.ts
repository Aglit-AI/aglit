import { subscribePhoneSync } from '../../../services/mobile-folder-sync';
import { isVisibleProjectDirectory, isVisibleRegisteredProject, projectName } from './projectDirectory';
import { useProjectEmployeeIdentity } from './useProjectEmployeeIdentity';
import { useCallback, useEffect, useRef, useState } from 'react';
import { p1_systemTools } from '../../../generated/tool-client';
import { readNativeLocalDeviceId } from '../../../hooks/useNativeLocalDeviceId';
import { useWebChatDockStore } from '../../../stores/webChatDockStore';

const key = (scope: string) => `aglit.new-chat.project:${scope}`;
const lastUsedProjectKey = (account: string) => `aglit.last-used-project:${account}`;
export function readLastUsedProject(account: string | null | undefined) {
  if (!account) return;
  try {
    const choice = JSON.parse(localStorage.getItem(lastUsedProjectKey(account)) ?? 'null') as { deviceId?: unknown; path?: unknown } | null;
    if (typeof choice?.deviceId === 'string' && typeof choice?.path === 'string' && isVisibleProjectDirectory(choice.path))
      return { deviceId: choice.deviceId, path: choice.path };
  } catch { return; }
}
export function rememberLastUsedProject(account: string | null | undefined, deviceId: string, path: string) {
  if (!account || !isVisibleProjectDirectory(path)) return;
  try { localStorage.setItem(lastUsedProjectKey(account), JSON.stringify({ deviceId, path })); }
  catch { return; }
}
const readValue = (scope: string, suffix = ''): string | null => {
  try { return localStorage.getItem(key(scope) + suffix); } catch { return null; }
};
const readSelectedProject = (scope: string) => {
  const path = readValue(scope);
  return path && isVisibleProjectDirectory(path) ? path : null;
};
const readProjects = (scope: string): string[] => {
  try {
    const values: unknown = JSON.parse(readValue(scope, ':projects') ?? '[]');
    const saved = Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096 && isVisibleProjectDirectory(value)) : [];
    const selected = readSelectedProject(scope);
    return [...new Set([...(selected ? [selected] : []), ...saved])].slice(0, 20);
  } catch { const selected = readSelectedProject(scope); return selected ? [selected] : []; }
};
export type SharedProject = {id: string; name: string; path: string; enabled: boolean; requires_mount?: boolean; mountedPath?: string};
type ProjectContext = {employeeId?: string | null; deviceId?: string | null; teamId?: string; reviewOnly?: boolean};
const sharedProjects = (data: unknown): SharedProject[] | null => {
  if (!data || typeof data !== 'object' || !('team_projects' in data) || !Array.isArray(data.team_projects)) return null;
  return data.team_projects.filter((value): value is SharedProject => !!value && typeof value.id === 'string' && typeof value.name === 'string' &&
    typeof value.path === 'string' && value.path.length > 0 && value.path.length <= 4096 && typeof value.enabled === 'boolean' && isVisibleRegisteredProject(value));
};
const pathKey = (value: string) => {
  const normalized = value.replace(/\\/g, '/').replace(/\/$/, '');
  return /^(?:[A-Za-z]:\/|\/\/)/.test(normalized) ? normalized.toLowerCase() : normalized;
};
// Once the catalog is authoritative, recents are limited to registered projects, so removed,
// hidden (credential) and temporary folders drop out of the picker.
const recentProjects = (selected: string | null, shared: SharedProject[], saved: string[], authoritative: boolean) => {
  const registered = new Set(shared.flatMap(project => [pathKey(project.path), ...(project.mountedPath ? [pathKey(project.mountedPath)] : [])]));
  return [...new Set([...(selected ? [selected] : []), ...shared.filter(project => project.enabled).map(project => project.path),
    ...saved.filter(path => !authoritative || registered.has(pathKey(path)))])].slice(0, 20);
};
// New chats open in the most recently used project that is still available, else the first listed one.
const defaultProject = (shared: SharedProject[], recent: string[]) => {
  const enabled = shared.filter(project => project.enabled);
  return recent.map(path => enabled.find(project => pathKey(project.path) === pathKey(path) || project.mountedPath === path)).find(Boolean) ?? enabled[0];
};

const readChoice = (scope: string, reviewOnly: boolean) => ({
  scope,
  path: reviewOnly ? readSelectedProject(scope) : null,
  id: reviewOnly ? readValue(scope, ':id') ?? undefined : undefined,
  name: reviewOnly ? readValue(scope, ':name') ?? undefined : undefined,
});

export function useNewChatProjectDirectory(scope: string, context?: ProjectContext) {
  const reviewOnly = context?.reviewOnly === true;
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const [selection, setSelection] = useState<{scope: string; path: string | null; projects: string[]; label?: string}>(() =>
    ({scope, path: readChoice(scope, reviewOnly).path, projects: readProjects(scope), label: readChoice(scope, reviewOnly).name}));
  const [failure, setFailure] = useState({scope, error: ''});
  const [refresh, setRefresh] = useState(0);
  const revision = useRef(0);
  const writes = useRef(Promise.resolve());
  const catalog = useRef<{scope: string; projects: SharedProject[]}>({scope, projects: []});
  const rememberedChoice = useRef<{scope: string; path: string | null; id?: string; name?: string}>(readChoice(scope, reviewOnly));
  const registrations = useRef(new Map<string, Promise<void>>());
  // Background restores that the runtime refused (for example a project outside this
  // employee or team, often while the selected employee's team is still loading).
  // They clear the choice quietly: an error the user didn't cause would only flash.
  // Focus, visibility and phone-sync refreshes must not retry them in a loop; picking
  // the project again still tries.
  const refusedRestores = useRef(new Set<string>());
  const pending = useRef<{scope: string; next: string; version: number} | null>(null);
  const employeeId = useProjectEmployeeIdentity(context?.employeeId);
  const deviceId = context?.deviceId ?? undefined, teamId = context?.teamId;
  const identity = JSON.stringify([scope, employeeId, deviceId, teamId, reviewOnly]);
  const activeIdentity = useRef(identity);
  activeIdentity.current = identity;
  const path = selection.scope === scope ? selection.path : readChoice(scope, reviewOnly).path;
  const projects = selection.scope === scope ? selection.projects : readProjects(scope);

  const persist = useCallback((next: string | null, recent: string[]) => {
    const selected = catalog.current.scope === scope ? catalog.current.projects.find(project => next && (pathKey(project.path) === pathKey(next) || project.mountedPath === next)) : undefined;
    const previous = rememberedChoice.current.scope === scope ? rememberedChoice.current : readChoice(scope, reviewOnly);
    const unchanged = next === previous.path;
    const label = selected?.name ?? (unchanged ? previous.name : undefined) ?? (next ? projectName(next) : undefined);
    rememberedChoice.current = {scope, path: next, id: selected?.id ?? (unchanged ? previous.id : undefined), name: label};
    setSelection({scope, path: next, projects: recent, label});
    try {
      if (reviewOnly) {
        if (next) localStorage.setItem(key(scope), next);
        else localStorage.removeItem(key(scope));
        if (selected) {
          localStorage.setItem(key(scope) + ':id', selected.id);
          localStorage.setItem(key(scope) + ':name', selected.name);
        } else if (!unchanged) {
          localStorage.removeItem(key(scope) + ':id');
          localStorage.removeItem(key(scope) + ':name');
        }
      }
      localStorage.setItem(key(scope) + ':projects', JSON.stringify(recent));
    } catch { /* The current UI choice also works without browser storage. */ }
  }, [scope, reviewOnly]);

  const openShared = useCallback(async (project: SharedProject, version: number) => {
    if (!employeeId) return;
    const result = await p1_systemTools.system({action:'get_team_projects', employee_id:employeeId, project_id:project.id,
      ...(teamId ? {team_id:teamId} : {})}, 'Open shared project', {
      employeeId, deviceId, userInitiated:true, source:'user', userHidden:true, persistExecution:false,
    });
    if (activeIdentity.current !== identity || revision.current !== version) return;
    const selected = result.data && typeof result.data === 'object' && 'selected' in result.data && result.data.selected;
    if (!result.success || typeof selected !== 'string' || !selected) throw Error(result.error || 'The shared project is unavailable.');
    const current = catalog.current.projects.find(item => item.id === project.id);
    if (current) current.mountedPath = selected;
    persist(selected, recentProjects(selected, catalog.current.projects, readProjects(scope), true));
    setFailure({scope, error:''});
  }, [employeeId, deviceId, teamId, identity, persist, scope]);

  useEffect(() => {
    if (!employeeId) return;
    let current = true;
    let latestLoad = 0;
    const load = async () => {
      await writes.current;
      if (!current) return;
      const request = ++latestLoad;
      const version = revision.current;
      try {
        const [result, preferenceDevice] = await Promise.all([
          p1_systemTools.system({action: 'get_team_projects', employee_id: employeeId, ...(teamId ? {team_id: teamId} : {})}, 'Load synced projects from Console',
            {employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false}),
          deviceId ?? (account ? readNativeLocalDeviceId() : null),
        ]);
        if (!current || request !== latestLoad || version !== revision.current || activeIdentity.current !== identity) return;
        const data = result.data;
        const shared = sharedProjects(data);
        if (!result.success || !data || typeof data !== 'object' || !shared) return;
        const authoritative = !('sync_unavailable' in data && data.sync_unavailable);
        const saved = rememberedChoice.current.scope === scope ? rememberedChoice.current : readChoice(scope, reviewOnly);
        if (!authoritative) {
          const previous = catalog.current.scope === scope ? catalog.current.projects : [];
          const available = [...shared.map(project => {
            const mountedPath = previous.find(entry => entry.id === project.id)?.mountedPath;
            return project.requires_mount && mountedPath ? {...project, mountedPath} : project;
          }), ...previous.filter(project => !shared.some(value => value.id === project.id))];
          catalog.current = {scope, projects: available};
          const savedPath = saved.path;
          const remembered = available.find(project => saved.id ? project.id === saved.id : !!savedPath &&
            (pathKey(project.path) === pathKey(savedPath) || project.mountedPath === savedPath));
          if ((!reviewOnly && remembered?.requires_mount && (!remembered.enabled || !remembered.mountedPath || remembered.mountedPath !== savedPath)) || (saved.id && !remembered)) {
            setSelection({scope, path:null, projects:available.map(project => project.path)});
            setFailure({scope, error:'The synced project is unavailable. Check that its source computer is online, then select it again before editing.'});
            return;
          }
          if (!reviewOnly && remembered?.requires_mount) return;
          const fallback = defaultProject(available.filter(project => reviewOnly || !project.requires_mount || project.mountedPath), readProjects(scope));
          const selected = saved.path ?? fallback?.mountedPath ?? fallback?.path ?? null;
          persist(selected, recentProjects(selected, available, readProjects(scope), false));
          setFailure({scope, error:''});
          return;
        }
        catalog.current = {scope, projects: shared};
        const local = saved.path, rememberedId = saved.id;
        const remembered = shared.find(project => project.enabled && (rememberedId ? project.id === rememberedId : !!local &&
          (pathKey(project.path) === pathKey(local) || project.mountedPath === local)));
        const lastUsed = readLastUsedProject(account);
        const preferred = lastUsed?.deviceId === preferenceDevice ? shared.find(project => project.enabled &&
          (pathKey(project.path) === pathKey(lastUsed.path) || project.mountedPath === lastUsed.path)) : undefined;
        const selected = (remembered ?? preferred)?.path ?? (!reviewOnly && !rememberedId ? local : null) ?? defaultProject(shared, readProjects(scope))?.path ?? null;
        const project = shared.find(item => item.enabled && item.path === selected);
        if (!reviewOnly && project?.requires_mount) {
          const restoreKey = JSON.stringify([identity, project.id]);
          if (refusedRestores.current.has(restoreKey)) {
            setSelection({scope, path:null, projects:shared.map(item => item.path)});
            return;
          }
          try { await openShared(project, version); }
          catch (error) {
            refusedRestores.current.add(restoreKey);
            if (current && version === revision.current && activeIdentity.current === identity) {
              setSelection({scope, path:null, projects:shared.map(item => item.path)});
              setFailure({scope, error:error instanceof Error ? error.message : 'The synced project is unavailable. Check that its source computer is online, then select it again.'});
            }
          }
        } else {
          persist(selected, recentProjects(selected, shared, readProjects(scope), true));
          setFailure({scope, error:''});
        }
      } catch { /* Offline catalog refresh never replaces this UI's remembered choice. */ }
    };
    let loading = false, requested = false;
    const reload = async () => {
      requested = true;
      if (loading) return;
      loading = true;
      try {
        while (current && requested) { requested = false; await load(); }
      } finally { loading = false; }
    };
    const unsubscribe = subscribePhoneSync(() => { void reload(); });
    void reload();
    const focus = () => { void reload(); };
    const visibility = () => { if (document.visibilityState !== 'hidden') void reload(); };
    window.addEventListener('focus', focus);
    window.addEventListener('aglit-projects-changed',focus);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('aglitMobileAppStateChange', visibility);
    return () => { current = false; unsubscribe(); window.removeEventListener('focus', focus); window.removeEventListener('aglit-projects-changed',focus); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('aglitMobileAppStateChange', visibility); };
  }, [scope, employeeId, deviceId, teamId, identity, persist, refresh, openShared, reviewOnly, account]);

  const register = useCallback((next: string, version: number) => {
    if (!employeeId) { pending.current = {scope, next, version}; return; }
    writes.current = writes.current.catch(() => undefined).then(async () => {
      if (activeIdentity.current !== identity || revision.current !== version) return;
      if (catalog.current.scope === scope && catalog.current.projects.some(project => pathKey(project.path) === pathKey(next))) return;
      const registrationKey = JSON.stringify([identity, pathKey(next)]);
      let registration = registrations.current.get(registrationKey);
      if (!registration) {
        registration = (async () => {
          const result = await p1_systemTools.system({action: 'initialize_project', employee_id: employeeId, ...(teamId ? {team_id: teamId} : {}), path: next}, 'Add synced project from Console',
            {employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false});
          if (!result.success) throw Error('Couldn’t add repo.');
          if (activeIdentity.current !== identity) return;
          const shared = sharedProjects(result.data);
          if (shared) catalog.current = {scope, projects: shared};
          if (revision.current === version) {
            const selected = result.data && typeof result.data === 'object' && 'selected' in result.data && typeof result.data.selected === 'string' ? result.data.selected : next;
            persist(selected, recentProjects(selected, catalog.current.scope === scope ? catalog.current.projects : [], readProjects(scope), false));
          }
          setRefresh(value => value + 1);
        })();
        registrations.current.set(registrationKey, registration);
        void registration.then(() => { registrations.current.delete(registrationKey); }, () => { registrations.current.delete(registrationKey); });
      }
      await registration;
    }).catch(() => {
      if (activeIdentity.current === identity && revision.current === version) setFailure({scope, error: 'Couldn’t add repo.'});
    });
  }, [scope, employeeId, deviceId, teamId, identity, persist]);
  useEffect(() => {
    const request = pending.current;
    if (!employeeId || !request) return;
    pending.current = null;
    if (request.scope === scope && request.version === revision.current) register(request.next, request.version);
  }, [scope, employeeId, register]);
  const select = useCallback((next: string) => {
    const project = catalog.current.scope === scope ? catalog.current.projects.find(item => item.path === next || item.mountedPath === next) : undefined;
    if (!isVisibleProjectDirectory(next) && (!project?.enabled || !isVisibleRegisteredProject(project))) return;
    const version = ++revision.current;
    const rememberSelection = async () => {
      if (!account) return;
      const preferenceDevice = deviceId ?? await readNativeLocalDeviceId();
      if (preferenceDevice && activeIdentity.current === identity && revision.current === version)
        rememberLastUsedProject(account, preferenceDevice, next);
    };
    pending.current = null;
    if (!reviewOnly && project?.requires_mount) {
      setSelection({scope, path:null, label:project.name, projects:readProjects(scope)});
      setFailure({scope, error:''});
      refusedRestores.current.delete(JSON.stringify([identity, project.id]));
      void openShared(project, version).then(rememberSelection).catch(error => {
        if (activeIdentity.current === identity && revision.current === version)
          setFailure({scope, error:error instanceof Error ? error.message : 'The shared project is unavailable.'});
      });
      return;
    }
    void rememberSelection();
    persist(next, [next, ...readProjects(scope).filter(path => pathKey(path) !== pathKey(next))].slice(0, 20));
    setFailure({scope, error: ''});
    if (catalog.current.scope !== scope || !catalog.current.projects.some(project => pathKey(project.path) === pathKey(next))) register(next, version);
  }, [scope, persist, register, identity, openShared, account, deviceId, reviewOnly]);
  const clearDraftProject = useCallback(() => {
    if (reviewOnly || activeIdentity.current !== identity) return;
    revision.current++;
    pending.current = null;
    rememberedChoice.current = readChoice(scope, false);
    // The next draft returns to the default project instead of starting without one.
    const fallback = catalog.current.scope === scope ? defaultProject(catalog.current.projects, readProjects(scope)) : undefined;
    const next = fallback ? fallback.mountedPath ?? (fallback.requires_mount ? null : fallback.path) : null;
    setSelection(current => ({scope, path: next, label: fallback?.name, projects: current.scope === scope ? current.projects : readProjects(scope)}));
    setFailure({scope, error: ''});
    if (fallback && !next) setRefresh(value => value + 1);
  }, [scope, identity, reviewOnly]);
  const label = selection.scope === scope ? selection.label : readChoice(scope, reviewOnly).name;
  return [path, select, projects, failure.scope === scope ? failure.error : '', label, clearDraftProject] as const;
}
