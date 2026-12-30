import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { readDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { subscribePhoneSync } from '../../../services/mobile-folder-sync';
import { isVisibleProjectDirectory, isVisibleRegisteredProject, projectName } from './projectDirectory';
import { useProjectEmployeeIdentity } from './useProjectEmployeeIdentity';
import type { ProjectSurface } from '@aglit-ai/types';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { p1_systemTools } from '../../../generated/tool-client';
import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import { newChatProjectSavedEvent, readNewChatProjectPreference, saveNewChatProjectChoice } from './newChatProjectPreference';
import { clearProjectConfirmation, projectConfirmationChallenge, setProjectConfirmation } from './ProjectConfirmation';

const key = (scope: string) => `aglit.new-chat.project:${scope}`;
const lastUsedProjectKey = (account: string) => `aglit.last-used-project:${account}`;
const PAIRING_REQUIRED = 'The project source must confirm this computer. Select the project to request a security code.';
const RESTORE_ATTEMPTS = 3, RESTORE_RETRY_MS = 6000, REFUSAL_RETRY_MS = 60_000, CATALOG_PATIENCE_MS = 12_000;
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
export type SharedProject = {id: string; name: string; path: string; enabled: boolean; hidden?: boolean; kind?: string; requires_mount?: boolean; mountedPath?: string; source_device_id?: string; source_employee_id?: string; surface?: ProjectSurface};
type ProjectContext = {onPickedPath?: (path: string) => void; employeeId?: string | null; deviceId?: string | null; teamId?: string; reviewOnly?: boolean; displayKey?: string};
// The project last shown per account, computer and employee. An employee switch shows it
// while the new connection authenticates instead of "Select project". Display only.
const shownProjectByDisplayKey = new Map<string, string>();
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
  const onPickedPath = useRef(context?.onPickedPath);
  onPickedPath.current = context?.onPickedPath;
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
  // The page each project shows beside the device. Kept apart from the catalog, which every
  // refresh replaces: a running page must not close because a list reloaded or a mount failed.
  const surfaces = useRef(new Map<string, ProjectSurface | null>());
  // Background restores that failed, with the reason shown next to the project's name.
  // Focus, visibility and phone-sync refreshes retry one only after REFUSAL_RETRY_MS, so a
  // short source outage heals by itself without a retry loop; picking it again retries now.
  const refusedRestores = useRef(new Map<string, {reason: string; at: number}>());
  const pending = useRef<{scope: string; next: string; version: number} | null>(null);
  const employeeId = useProjectEmployeeIdentity(context?.employeeId);
  const deviceId = context?.deviceId ?? undefined, teamId = context?.teamId;
  const identity = JSON.stringify([scope, employeeId, deviceId, teamId, reviewOnly]);
  // A scope change clears the selection before the catalog and saved choice arrive.
  const [restoredIdentity, setRestoredIdentity] = useState<string | null>(null);
  const activeIdentity = useRef(identity);
  const manualIdentity = useRef<string | null>(null);
  const confirmationKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (activeIdentity.current === identity) return;
    activeIdentity.current = identity;
    setRestoredIdentity(null);
    // A manual pick wins over refreshes for this visit. Coming back must
    // restore the saved project through the current computer's catalog.
    manualIdentity.current = null;
    if (confirmationKey.current) clearProjectConfirmation(confirmationKey.current);
    confirmationKey.current = null;
    // Invalidate late opens even on A → B → A. A local folder picked before
    // its employee resolved still needs to register in that same scope.
    if (pending.current?.scope !== scope) {
      revision.current++;
      pending.current = null;
    }
  }, [identity, scope]);
  const rememberSurface = useCallback((project: SharedProject, surface: ProjectSurface | undefined, mounted?: string) => {
    for (const place of [`name:${project.name}`, pathKey(mounted ?? project.path)])
      surfaces.current.set(JSON.stringify([identity, place]), surface ?? null);
  }, [identity]);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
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

  const openShared = useCallback(async (project: SharedProject, version: number, intent?: 'select' | {challenge_id: string; code: string}) => {
    if (!employeeId) return;
    const open = (verification?: {request_pairing: true} | {challenge_id: string; code: string}) =>
      p1_systemTools.system({action:'get_team_projects', employee_id:employeeId, project_id:project.id,
        ...(teamId ? {team_id:teamId} : {}), ...verification}, 'Open shared project', {
        employeeId, deviceId, userInitiated:true, source:'user', userHidden:true, persistExecution:false,
      });
    let result = await open(intent === 'select' ? undefined : intent);
    // Saved choices also open automatically. Only an explicit selection may
    // retry a denied mount through the source's security-code prompt.
    if (intent === 'select' && !result.success && result.error?.includes(PAIRING_REQUIRED) &&
        activeIdentity.current === identity && revision.current === version) {
      result = await open({request_pairing: true});
    }
    if (activeIdentity.current !== identity || revision.current !== version) return;
    const selected = result.data && typeof result.data === 'object' && 'selected' in result.data && result.data.selected;
    if (!result.success || typeof selected !== 'string' || !selected) throw Error(result.error || 'The shared project is unavailable.');
    const current = catalog.current.projects.find(item => item.id === project.id);
    const surface = result.data && typeof result.data === 'object' && 'project_surface' in result.data
      ? result.data.project_surface as ProjectSurface | undefined : undefined;
    if (current) {
      current.mountedPath = selected;
      current.surface = surface;
    }
    rememberSurface(project, surface, selected);
    // Only a successful explicit mount should change the default for other sessions.
    if (intent) onPickedPath.current?.(selected);
    if (intent && !reviewOnly) saveNewChatProjectChoice(account, employeeId, project.id, project.name);
    persist(selected, recentProjects(selected, catalog.current.projects, readProjects(scope), true));
    setFailure({scope, error:''});
  }, [employeeId, deviceId, teamId, identity, persist, scope, account, reviewOnly, rememberSurface]);
  // The source computer asked to confirm this computer again: offer the code entry
  // in the picker instead of the raw tool error.
  const offerConfirmation = useCallback((project: SharedProject, error: unknown) => {
    const challengeId = projectConfirmationChallenge(error);
    if (!challengeId) return undefined;
    const key = JSON.stringify([identity, scope, project.id, challengeId]);
    confirmationKey.current = key;
    setProjectConfirmation({key, projectName: project.name, submit: async code => {
      if (activeIdentity.current !== identity || confirmationKey.current !== key) throw Error('Select the project again to confirm it.');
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
      const stale = () => !current || request !== latestLoad || version !== revision.current || activeIdentity.current !== identity;
      const preference = !reviewOnly && account ? readNewChatProjectPreference(account, employeeId).catch(() => null) : null;
      // A phone without a catalog cannot infer a local project from the
      // account's last remote chat. Only use that fallback after matching an
      // actual catalog entry. Preserve explicit choices for this employee.
      const phone = isMobileNativeRuntimeView();
      const rememberedName = (choice: Awaited<typeof preference>) =>
        choice?.employeeProjectName ?? (phone ? undefined : choice?.overallProjectName) ?? undefined;
      // The catalog could not be read: keep showing the current or remembered project by name
      // and say why, never a bare "Select project".
      const unavailable = async (reason: string) => {
        const lastUsed = await preference;
        if (stale() || !reviewOnly && manualIdentity.current === identity) return;
        const known = catalog.current.scope === scope ? catalog.current.projects : [];
        const rememberedId = reviewOnly ? rememberedChoice.current.id : lastUsed?.employeeProjectId ?? lastUsed?.overallProjectId;
        const name = known.find(project => project.id === rememberedId)?.name ??
          (reviewOnly ? rememberedChoice.current.name : rememberedName(lastUsed)) ?? undefined;
        const shown = selectionRef.current.scope === scope ? selectionRef.current : undefined;
        if (shown?.path) return;
        setSelection(previous => previous.scope === scope && (previous.path || previous.label) ? previous
          : {scope, path: null, label: name, projects: readProjects(scope)});
        // Older installed runtimes reject the whole list if a source is offline.
        // Preserve the user's selection and don't treat an outage as an empty list.
        const offline = phone && reason.endsWith('Project source unavailable');
        setFailure({scope, error: offline
          ? 'Project sync is unavailable. Reopen the picker when the source computer reconnects.'
          : `Couldn’t load this computer’s projects: ${reason}`});
      };
      // An unreachable computer can leave the request pending for minutes: say so meanwhile.
      // A late answer still applies normally.
      // The phone's own discovery deadline is 12 s. A UI timer started before
      // that request would declare an outage just as the phone returns its list.
      const slow = phone ? undefined : setTimeout(() => {
        void unavailable('it is not answering. Check that Aglit is running on it.');
      }, CATALOG_PATIENCE_MS);
      try {
        const result = await p1_systemTools.system({action: 'get_team_projects', employee_id: employeeId, ...(teamId ? {team_id: teamId} : {})}, 'Load synced projects from Console',
          {employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false})
          .finally(() => clearTimeout(slow));
        if (stale()) return;
        const data = result.data;
        const shared = sharedProjects(data);
        if (!result.success || !data || typeof data !== 'object' || !shared) {
          await unavailable(result.error || 'the computer returned no project list.');
          return;
        }
        const authoritative = !('sync_unavailable' in data && data.sync_unavailable);
        const saved = rememberedChoice.current.scope === scope ? rememberedChoice.current : readChoice(scope, reviewOnly);
        if (!authoritative) {
          // Sync is briefly down: keep the last selected project instead of dropping the
          // choice. The next authoritative catalog confirms or replaces it.
          if (catalog.current.scope !== scope || !catalog.current.projects.length) catalog.current = {scope, projects: shared};
          const known = catalog.current.projects;
          const lastUsed = await preference;
          if (!current || request !== latestLoad || version !== revision.current || activeIdentity.current !== identity) return;
          if (!reviewOnly && manualIdentity.current === identity) return;
          const kept = known.find(project => saved.id ? project.id === saved.id
            : !!saved.path && (pathKey(project.path) === pathKey(saved.path) || project.mountedPath === saved.path))
            ?? known.find(project => project.id === lastUsed?.employeeProjectId)
            ?? known.find(project => project.id === lastUsed?.overallProjectId);
          const keptPath = kept ? kept.mountedPath ?? (kept.requires_mount ? null : kept.path)
            : saved.path;
          const keptName = kept?.name ?? (keptPath ? projectName(keptPath) : rememberedName(lastUsed));
          setSelection(previous => previous.scope === scope && (previous.path || previous.label) ? previous
            : {scope, path: keptPath, label: keptName, projects: readProjects(scope)});
          const shown = selectionRef.current.scope === scope ? selectionRef.current : undefined;
          // The picker reports its own live sync result. Don't carry a background
          // discovery warning into a new, empty phone selection.
          const emptyPhoneChoice = phone && !reviewOnly && !keptName && !shown?.label;
          setFailure({scope, error: keptPath || shown?.path || emptyPhoneChoice ? '' : 'Projects are temporarily unavailable. Retry when sync reconnects.'});
          return;
        }
        catalog.current = {scope, projects: shared};
        for (const project of shared) if (!project.requires_mount) rememberSurface(project, project.surface);
        setSelection(previous => previous.scope === scope
          ? {...previous, projects: recentProjects(null, shared, readProjects(scope), true)}
          : {scope, path: null, projects: recentProjects(null, shared, readProjects(scope), true)});
        if (!reviewOnly && manualIdentity.current === identity) return;
        const local = saved.path, rememberedId = saved.id;
        const remembered = shared.find(project => project.enabled && (rememberedId ? project.id === rememberedId : !!local &&
          (pathKey(project.path) === pathKey(local) || project.mountedPath === local)));
        const lastUsed = await preference;
        // The remembered project (this employee's, else the account's last one) wins; with none,
        // the only or first registered project. A project that fails to open stays selected
        // by name with its reason: silently moving to another project hid every failure.
        const preferred = [lastUsed?.employeeProjectId, lastUsed?.overallProjectId].map(projectId =>
          shared.find(project => project.id === projectId)).find(Boolean);
        if (stale()) return;
        const restored = reviewOnly ? remembered : preferred;
        const project = restored ?? defaultProject(shared, reviewOnly ? readProjects(scope) : []);
        const selected = project?.path ?? null;
        if (!project) {
          persist(null, recentProjects(null, shared, readProjects(scope), true));
          // An authoritative empty list is a valid first-run state.
          setFailure({scope, error: ''});
          return;
        }
        if (!reviewOnly && project.requires_mount) {
          const restoreKey = JSON.stringify([identity, project.id]);
          const refusal = refusedRestores.current.get(restoreKey);
          const refused = refusal && Date.now() - refusal.at < REFUSAL_RETRY_MS ? refusal.reason : undefined;
          if (refused !== undefined) {
            const shown = selectionRef.current.scope === scope ? selectionRef.current : undefined;
            if (!shown?.path) {
              setSelection({scope, path:null, label:project.name, projects:recentProjects(null, shared, readProjects(scope), true)});
              setFailure({scope, error:refused});
            }
            return;
          }
          // Show the project while its share opens instead of "Select project".
          setSelection(previous => previous.scope === scope && previous.path ? previous
            : {scope, path:null, label:project.name, projects:recentProjects(null, shared, readProjects(scope), true)});
          setFailure({scope, error:''});
          const live = () => current && version === revision.current && activeIdentity.current === identity;
          // A busy source computer can fail one open; try again before giving up. The runtime
          // repeats a failure for 5 s, so wait longer than that between attempts.
          let failure: unknown;
          for (let attempt = 0; attempt < RESTORE_ATTEMPTS; attempt++) {
            if (attempt) await new Promise(resolve => setTimeout(resolve, RESTORE_RETRY_MS * attempt));
            if (!live()) return;
            try { await openShared(project, version); failure = undefined; break; }
            catch (error) {
              failure = error;
              // A refused tunnel needs an access change. Retrying adds 18 s before the user sees why.
              if (projectConfirmationChallenge(error) || error instanceof Error &&
                  (error.message.includes(PAIRING_REQUIRED) || error.message.includes('SSH tunnel request failed (HTTP 403)'))) break;
            }
          }
          if (failure) {
            if (live()) {
              const confirmation = offerConfirmation(project, failure);
              const reason = confirmation ?? `${project.name} couldn’t open: ${failure instanceof Error ? failure.message : 'its source computer did not answer.'} Pick it again to retry.`;
              refusedRestores.current.set(restoreKey, {reason, at: Date.now()});
              setSelection({scope, path:null, label:project.name, projects:recentProjects(null, shared, readProjects(scope), true)});
              setFailure({scope, error:reason});
            }
          }
        } else {
          persist(selected, recentProjects(selected, shared, readProjects(scope), true));
          setFailure({scope, error:''});
        }
      } catch (error) {
        // An offline refresh keeps the remembered choice and says why.
        if (!stale()) await unavailable(error instanceof Error && error.message ? error.message : 'the computer did not answer.');
      }
    };
    let loading = false, requested = false;
    // Focus, visibility and native foregrounding can describe the same wake.
    // Only a real catalog or choice change needs a follow-up during a read.
    const reload = async (changed: boolean) => {
      if (changed) requested = true;
      if (loading || !current || !readDocumentVisibility()) return;
      loading = true;
      try {
        do {
          requested = false;
          await load();
          if (current && activeIdentity.current === identity) setRestoredIdentity(identity);
        } while (current && requested && readDocumentVisibility());
      } finally { loading = false; }
    };
    const changed = () => { void reload(true); };
    const wake = () => { void reload(false); };
    const unsubscribe = subscribePhoneSync(changed);
    wake();
    window.addEventListener('focus', wake);
    window.addEventListener(newChatProjectSavedEvent, changed);
    window.addEventListener('aglit-projects-changed', changed);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('aglitMobileAppStateChange', wake);
    return () => {
      current = false;
      unsubscribe();
      window.removeEventListener('focus', wake);
      window.removeEventListener(newChatProjectSavedEvent, changed);
      window.removeEventListener('aglit-projects-changed', changed);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('aglitMobileAppStateChange', wake);
    };
  }, [scope, employeeId, deviceId, teamId, identity, persist, refresh, openShared, offerConfirmation, reviewOnly, account, rememberSurface]);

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
            const added = shared?.find(project => pathKey(project.path) === pathKey(selected) || project.mountedPath === selected);
            if (!reviewOnly && added) saveNewChatProjectChoice(account, employeeId, added.id, added.name);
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
  }, [scope, employeeId, deviceId, teamId, identity, persist, reviewOnly, account]);
  useEffect(() => {
    const request = pending.current;
    if (!employeeId || !request) return;
    pending.current = null;
    if (request.scope === scope && request.version === revision.current) register(request.next, request.version);
  }, [scope, employeeId, register]);
  const select = useCallback((next: string, picked?: SharedProject) => {
    if (activeIdentity.current !== identity) return;
    // The picker can finish its own catalog read before the background restore. Keep the
    // exact registration it showed so a synced path cannot fall through to initialize_project.
    const known = catalog.current.scope === scope ? catalog.current.projects : [];
    if (picked) {
      if (picked.path !== next || !picked.enabled || !isVisibleRegisteredProject(picked)) return;
      catalog.current = {scope, projects: [picked, ...known.filter(item => item.id !== picked.id)]};
    }
    const project = picked ?? known.find(item => item.path === next || item.mountedPath === next);
    if (!isVisibleProjectDirectory(next) && (!project?.enabled || !isVisibleRegisteredProject(project))) return;
    const version = ++revision.current;
    manualIdentity.current = identity;
    pending.current = null;
    confirmationKey.current = null;
    clearProjectConfirmation();
    if (!reviewOnly && project?.requires_mount) {
      setSelection({scope, path:null, label:project.name, projects:readProjects(scope)});
      setFailure({scope, error:''});
      refusedRestores.current.delete(JSON.stringify([identity, project.id]));
      void openShared(project, version, 'select').catch(error => {
        if (activeIdentity.current === identity && revision.current === version)
          setFailure({scope, error:offerConfirmation(project, error) ?? (error instanceof Error ? error.message : 'The shared project is unavailable.')});
      });
      return;
    }
    if (!reviewOnly && project?.enabled) saveNewChatProjectChoice(account, employeeId, project.id, project.name);
    onPickedPath.current?.(next);
    persist(next, [next, ...readProjects(scope).filter(path => pathKey(path) !== pathKey(next))].slice(0, 20));
    setFailure({scope, error: ''});
    if (catalog.current.scope !== scope || !catalog.current.projects.some(project => pathKey(project.path) === pathKey(next))) register(next, version);
  }, [scope, persist, register, identity, openShared, offerConfirmation, reviewOnly, account, employeeId]);
  const currentLabel = selection.scope === scope ? selection.label : undefined;
  const displayKey = context?.displayKey;
  const settled = selection.scope === scope && Boolean(employeeId);
  const shownLabel = currentLabel ?? (path ? projectName(path) : undefined);
  useEffect(() => {
    if (!displayKey || !settled) return;
    if (shownLabel) shownProjectByDisplayKey.set(displayKey, shownLabel);
    else shownProjectByDisplayKey.delete(displayKey);
  }, [displayKey, settled, shownLabel]);
  const label = currentLabel ?? (!settled && !path && displayKey ? shownProjectByDisplayKey.get(displayKey) : undefined);
  const project = path && catalog.current.scope === scope ? catalog.current.projects.find(project => project.enabled &&
    (pathKey(project.path) === pathKey(path) || project.mountedPath === path)) : undefined;
  const source = project?.source_device_id && project.source_employee_id
    ? {device_id:project.source_device_id, employee_id:project.source_employee_id} : undefined;
  const projectIdToRemember = reviewOnly ? undefined : project?.id;
  const surfacePlace = path ? pathKey(path) : currentLabel ? `name:${currentLabel}` : undefined;
  const surface = surfacePlace ? surfaces.current.get(JSON.stringify([identity, surfacePlace])) ?? null : null;
  return [path, select, projects, failure.scope === scope ? failure.error : '', label, project?.id, source, projectIdToRemember, surface,
    catalog.current.scope === scope ? catalog.current.projects : undefined, restoredIdentity !== identity] as const;
}
