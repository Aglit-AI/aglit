import { subscribePhoneSync } from '../../../services/mobile-folder-sync';
import { isVisibleProjectDirectory, isVisibleRegisteredProject, projectName } from './projectDirectory';
import { useProjectEmployeeIdentity } from './useProjectEmployeeIdentity';
import { useCallback, useEffect, useRef, useState } from 'react';
import { p1_systemTools } from '../../../generated/tool-client';
import { readNativeLocalDeviceId } from '../../../hooks/useNativeLocalDeviceId';
import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import { clearProjectConfirmation, projectConfirmationChallenge, setProjectConfirmation } from './ProjectConfirmation';

const key = (scope: string) => `aglit.new-chat.project:${scope}`;
const lastUsedProjectKey = (account: string) => `aglit.last-used-project:${account}`;
const RESTORE_ATTEMPTS = 3, RESTORE_RETRY_MS = 6000;
type LastUsedChoice = { deviceId?: unknown; path?: unknown; byDevice?: Record<string, { path?: unknown; projectId?: unknown }> };
const readLastUsedChoice = (account: string): LastUsedChoice | null => {
  try {
    const choice: unknown = JSON.parse(localStorage.getItem(lastUsedProjectKey(account)) ?? 'null');
    return choice && typeof choice === 'object' ? choice as LastUsedChoice : null;
  } catch { return null; }
};
/** The account's most recent project. With a device, that device's own last project:
 * synced (mounted) projects are matched by `projectId`, since their mount folder changes. */
export function readLastUsedProject(account: string | null | undefined, deviceId?: string | null): { deviceId: string; path: string; projectId?: string } | undefined {
  if (!account) return;
  const choice = readLastUsedChoice(account);
  if (deviceId) {
    const entry = choice?.byDevice?.[deviceId];
    const projectId = typeof entry?.projectId === 'string' ? entry.projectId : undefined;
    if (typeof entry?.path === 'string' && (projectId || isVisibleProjectDirectory(entry.path)))
      return { deviceId, path: entry.path, ...(projectId ? { projectId } : {}) };
    // Choices saved before per-device memory.
    if (choice?.deviceId !== deviceId) return;
  }
  if (typeof choice?.deviceId === 'string' && typeof choice?.path === 'string' && isVisibleProjectDirectory(choice.path))
    return { deviceId: choice.deviceId, path: choice.path };
}
export function rememberLastUsedProject(account: string | null | undefined, deviceId: string, path: string, projectId?: string) {
  if (!account || !projectId && !isVisibleProjectDirectory(path)) return;
  try {
    const previous = readLastUsedChoice(account);
    const byDevice = previous?.byDevice && typeof previous.byDevice === 'object' ? previous.byDevice : {};
    // The top-level choice stays a visible path for callers that list folders (Deploys).
    const latest = isVisibleProjectDirectory(path) ? { deviceId, path } : { deviceId: previous?.deviceId, path: previous?.path };
    localStorage.setItem(lastUsedProjectKey(account), JSON.stringify({ ...latest,
      byDevice: { ...byDevice, [deviceId]: { path, ...(projectId ? { projectId } : {}) } } }));
  } catch { return; }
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
export type SharedProject = {id: string; name: string; path: string; enabled: boolean; hidden?: boolean; kind?: string; requires_mount?: boolean; mountedPath?: string; source_device_id?: string; source_employee_id?: string};
type ProjectContext = {employeeId?: string | null; deviceId?: string | null; teamId?: string; reviewOnly?: boolean};
const sharedProjects = (data: unknown): SharedProject[] | null => {
  if (!data || typeof data !== 'object' || !('team_projects' in data) || !Array.isArray(data.team_projects)) return null;
  return data.team_projects.filter((value): value is SharedProject => !!value && typeof value.id === 'string' && typeof value.name === 'string' &&
    typeof value.path === 'string' && value.path.length > 0 && value.path.length <= 4096 && value.enabled === true && isVisibleRegisteredProject(value));
};
const pathKey = (value: string) => {
  const normalized = value.replace(/\\/g, '/').replace(/\/$/, '');
  return /^(?:[A-Za-z]:\/|\/\/)/.test(normalized) ? normalized.toLowerCase() : normalized;
};
// Once the catalog is authoritative, recents are limited to registered projects, so removed,
// hidden (credential) and temporary folders drop out of the picker.
const recentProjects = (selected: string | null, shared: SharedProject[], saved: string[], _authoritative: boolean) => {
  const registered = new Set(shared.filter(project => project.enabled && isVisibleRegisteredProject(project)).flatMap(project => [pathKey(project.path), ...(project.mountedPath ? [pathKey(project.mountedPath)] : [])]));
  return [...new Set([...(selected ? [selected] : []), ...shared.filter(project => project.enabled).map(project => project.path),
    ...saved.filter(path => registered.has(pathKey(path)))])].slice(0, 20);
};
// New chats open in the most recently used project that is still available, else the first listed one.
const defaultProject = (shared: SharedProject[], recent: string[]) => {
  const enabled = shared.filter(project => project.enabled && isVisibleRegisteredProject(project));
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
    ({scope, path: null, projects: []}));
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
  const path = selection.scope === scope ? selection.path : null;
  const projects = selection.scope === scope ? selection.projects : [];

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

  const openShared = useCallback(async (project: SharedProject, version: number, authentication?: {challenge_id: string; code: string}) => {
    if (!employeeId) return;
    const result = await p1_systemTools.system({action:'get_team_projects', employee_id:employeeId, project_id:project.id,
      ...(teamId ? {team_id:teamId} : {}), ...authentication}, 'Open shared project', {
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
  // The source computer asked to confirm this computer again: offer the code entry
  // in the picker instead of the raw tool error.
  const offerConfirmation = useCallback((project: SharedProject, error: unknown) => {
    const challengeId = projectConfirmationChallenge(error);
    if (!challengeId) return undefined;
    setProjectConfirmation({key: JSON.stringify([identity, scope, project.id, challengeId]), projectName: project.name, submit: async code => {
      const version = ++revision.current;
      refusedRestores.current.delete(JSON.stringify([identity, project.id]));
      await openShared(project, version, {challenge_id: challengeId, code});
    }});
    return `Enter the security code from ${project.name}’s source computer to open it.`;
  }, [identity, scope, openShared]);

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
        const preferenceDevice = deviceId ?? (readLastUsedProject(account) ? readNativeLocalDeviceId() : null);
        const result = await p1_systemTools.system({action: 'get_team_projects', employee_id: employeeId, ...(teamId ? {team_id: teamId} : {})}, 'Load synced projects from Console',
          {employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false});
        if (!current || request !== latestLoad || version !== revision.current || activeIdentity.current !== identity) return;
        const data = result.data;
        const shared = sharedProjects(data);
        if (!result.success || !data || typeof data !== 'object' || !shared) return;
        const authoritative = !('sync_unavailable' in data && data.sync_unavailable);
        const saved = rememberedChoice.current.scope === scope ? rememberedChoice.current : readChoice(scope, reviewOnly);
        if (!authoritative) {
          // Sync is briefly down: keep the last selected project instead of dropping the
          // choice. The next authoritative catalog confirms or replaces it.
          if (catalog.current.scope !== scope || !catalog.current.projects.length) catalog.current = {scope, projects: shared};
          const known = catalog.current.projects;
          const lastUsedDevice = await preferenceDevice;
          if (!current || request !== latestLoad || version !== revision.current || activeIdentity.current !== identity) return;
          const lastUsed = lastUsedDevice ? readLastUsedProject(account, lastUsedDevice) : undefined;
          const kept = known.find(project => saved.id ? project.id === saved.id
            : !!saved.path && (pathKey(project.path) === pathKey(saved.path) || project.mountedPath === saved.path))
            ?? (lastUsed ? known.find(project => lastUsed.projectId ? project.id === lastUsed.projectId
              : pathKey(project.path) === pathKey(lastUsed.path) || project.mountedPath === lastUsed.path) : undefined);
          const keptPath = kept ? kept.mountedPath ?? (kept.requires_mount ? null : kept.path)
            : saved.path ?? (lastUsed && isVisibleProjectDirectory(lastUsed.path) ? lastUsed.path : null);
          setSelection(previous => previous.scope === scope && (previous.path || previous.label) ? previous
            : {scope, path: keptPath, label: kept?.name ?? (keptPath ? projectName(keptPath) : undefined), projects: readProjects(scope)});
          setFailure({scope, error: kept || keptPath ? '' : 'Projects are temporarily unavailable. Retry when sync reconnects.'});
          return;
        }
        catalog.current = {scope, projects: shared};
        setSelection(previous => previous.scope === scope
          ? {...previous, projects: recentProjects(null, shared, readProjects(scope), true)}
          : {scope, path: null, projects: recentProjects(null, shared, readProjects(scope), true)});
        setFailure({scope, error:''});
        const local = saved.path, rememberedId = saved.id;
        const remembered = shared.find(project => project.enabled && (rememberedId ? project.id === rememberedId : !!local &&
          (pathKey(project.path) === pathKey(local) || project.mountedPath === local)));
        const preferenceDeviceId = await preferenceDevice;
        const lastUsed = !remembered && preferenceDeviceId ? readLastUsedProject(account, preferenceDeviceId) : undefined;
        const preferred = lastUsed ? shared.find(project => project.enabled && isVisibleRegisteredProject(project) &&
          (lastUsed.projectId ? project.id === lastUsed.projectId
            : pathKey(project.path) === pathKey(lastUsed.path) || project.mountedPath === lastUsed.path)) : undefined;
        if (!current || request !== latestLoad || version !== revision.current || activeIdentity.current !== identity) return;
        const selected = (remembered ?? preferred)?.path ?? defaultProject(shared, readProjects(scope))?.path ?? null;
        const project = shared.find(item => item.enabled && item.path === selected);
        if (!reviewOnly && project?.requires_mount) {
          const restoreKey = JSON.stringify([identity, project.id]);
          if (refusedRestores.current.has(restoreKey)) {
            setSelection({scope, path:null, projects:shared.map(item => item.path)});
            return;
          }
          // Show the project while its share opens instead of "Select project".
          setSelection(previous => previous.scope === scope && previous.path ? previous
            : {scope, path:null, label:project.name, projects:recentProjects(null, shared, readProjects(scope), true)});
          const live = () => current && version === revision.current && activeIdentity.current === identity;
          // A busy source computer can fail one open; try again before giving up. The runtime
          // repeats a failure for 5 s, so wait longer than that between attempts.
          let failure: unknown;
          for (let attempt = 0; attempt < RESTORE_ATTEMPTS; attempt++) {
            if (attempt) await new Promise(resolve => setTimeout(resolve, RESTORE_RETRY_MS * attempt));
            if (!live()) return;
            try { await openShared(project, version); failure = undefined; break; }
            catch (error) { failure = error; if (projectConfirmationChallenge(error)) break; }
          }
          if (failure) {
            refusedRestores.current.add(restoreKey);
            if (live()) {
              setSelection({scope, path:null, projects:shared.map(item => item.path)});
              setFailure({scope, error:offerConfirmation(project, failure) ?? (failure instanceof Error ? failure.message : 'The synced project is unavailable. Check that its source computer is online, then select it again.')});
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
  }, [scope, employeeId, deviceId, teamId, identity, persist, refresh, openShared, offerConfirmation, reviewOnly, account]);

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
        rememberLastUsedProject(account, preferenceDevice, next, project?.id);
    };
    pending.current = null;
    clearProjectConfirmation();
    if (!reviewOnly && project?.requires_mount) {
      setSelection({scope, path:null, label:project.name, projects:readProjects(scope)});
      setFailure({scope, error:''});
      refusedRestores.current.delete(JSON.stringify([identity, project.id]));
      void openShared(project, version).then(rememberSelection).catch(error => {
        if (activeIdentity.current === identity && revision.current === version)
          setFailure({scope, error:offerConfirmation(project, error) ?? (error instanceof Error ? error.message : 'The shared project is unavailable.')});
      });
      return;
    }
    void rememberSelection();
    persist(next, [next, ...readProjects(scope).filter(path => pathKey(path) !== pathKey(next))].slice(0, 20));
    setFailure({scope, error: ''});
    if (catalog.current.scope !== scope || !catalog.current.projects.some(project => pathKey(project.path) === pathKey(next))) register(next, version);
  }, [scope, persist, register, identity, openShared, offerConfirmation, account, deviceId, reviewOnly]);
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
  const label = selection.scope === scope ? selection.label : undefined;
  const project = path && catalog.current.scope === scope ? catalog.current.projects.find(project => project.enabled &&
    (pathKey(project.path) === pathKey(path) || project.mountedPath === path)) : undefined;
  const source = project?.source_device_id && project.source_employee_id
    ? {device_id:project.source_device_id, employee_id:project.source_employee_id} : undefined;
  return [path, select, projects, failure.scope === scope ? failure.error : '', label, clearDraftProject, project?.id, source] as const;
}
