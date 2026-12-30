import { subscribePhoneSync } from '../../../services/mobile-folder-sync';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowUp, Check, Folder, Search } from 'lucide-react';
import type { SharedProject } from './useNewChatProjectDirectory';
import { ProjectConfirmationPrompt } from './ProjectConfirmation';
import { p1_systemTools } from '../../../generated/tool-client';
import { Dialog } from '../../Dialog';
import { MiddleEllipsis } from '../../ui/MiddleEllipsis';
import { VirtualList } from '../../shared/VirtualList';
import { browseProject, directoryCompletionQuery, isVisibleProjectDirectory, isVisibleRegisteredProject, projectName, projectSeparator, type ProjectDirectory } from './projectDirectory';

const primaryButtonStyle = { backgroundColor: 'var(--aglit-color-raised)', color: 'var(--aglit-color-text)' };
const button = 'min-h-11 rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)] px-3 py-2 text-xs disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-neutral-500';
type Props = { initialProjects?: SharedProject[]; onProjectsLoaded?(projects: SharedProject[]): void; employeeId: string; deviceId?: string; teamId?: string; value: string | null; projects: string[]; preferenceError?: string; supported: boolean | null; onSelect(path: string, project?: SharedProject): void; onClose(): void; onAddProject?(): void; embedded?: boolean; initiallyCreating?: boolean };

export function ProjectDirectoryPicker({ initialProjects, onProjectsLoaded, employeeId, deviceId, teamId, value, projects, preferenceError, supported, onSelect, onClose, onAddProject, embedded = false, initiallyCreating = false }: Props) {
  const [teamProjects, setTeamProjects] = useState<SharedProject[]>(initialProjects ?? []);
  const [teamError, setTeamError] = useState('');
  const [loadingTeamProjects, setLoadingTeamProjects] = useState(true);
  useEffect(() => {
    const controller = new AbortController(); if (!initialProjects) setTeamProjects([]); setTeamError(''); setLoadingTeamProjects(true);
    const load = () => p1_systemTools.system({action:'get_team_projects',employee_id:employeeId,...(teamId?{team_id:teamId}:{})},
      'Load team projects from Console', {employeeId,deviceId,userInitiated:true,source:'user',userHidden:true,persistExecution:false})
      .then(result => {
        if (controller.signal.aborted) return;
        const data = result.data;
        if (!result.success || !data || !('team_projects' in data) || !Array.isArray(data.team_projects)) throw Error('Team folders unavailable');
        setTeamProjects(data.team_projects);
        onProjectsLoaded?.(data.team_projects);
        setTeamError(data.sync_unavailable ? 'Sync is temporarily unavailable. Saved team folders are still listed.' : '');
      })
      .catch(() => { if (!controller.signal.aborted) setTeamError('Couldn’t load team folders. Retry by reopening the picker.'); })
      .finally(() => { if (!controller.signal.aborted) setLoadingTeamProjects(false); });
    let loading = false, requested = false;
    const refresh = async () => {
      requested = true;
      if (loading) return;
      loading = true;
      try {
        while (!controller.signal.aborted && requested) { requested = false; await load(); }
      } finally { loading = false; }
    };
    const unsubscribe = subscribePhoneSync(() => { void refresh(); });
    void refresh();
    return () => { controller.abort(); unsubscribe(); };
  }, [employeeId, deviceId, teamId]);
  const [creating, setCreating] = useState(initiallyCreating);
  useEffect(() => { if (embedded) setCreating(initiallyCreating); }, [embedded, initiallyCreating]);
  // Back from the Add view returns keyboard focus to the button that opened it.
  const addButton = useRef<HTMLButtonElement>(null);
  const wasCreating = useRef(creating);
  useEffect(() => {
    if (wasCreating.current && !creating && !embedded) addButton.current?.focus({ preventScroll: true });
    wasCreating.current = creating;
  }, [creating, embedded]);
  const [search, setSearch] = useState('');
  const [input, setInput] = useState(value ? value + projectSeparator(value) : '');
  const [directory, setDirectory] = useState<ProjectDirectory>();
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false);
  const [error, setError] = useState(''), [highlight, setHighlight] = useState(-1);
  const cache = useRef(new Map<string, ProjectDirectory>());
  const initial = useRef(value);
  const alive = useRef(true);
  const listId = useId();
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const query = useMemo(() => directoryCompletionQuery(input), [input]);
  useEffect(() => {
    alive.current = true;
    if (!supported || !creating) return;
    let current = true;
    setLoading(true);
    void browseProject(employeeId, initial.current ?? undefined, deviceId).then(result => {
      if (!current) return;
      cache.current.set(result.path, result); setDirectory(result);
      setInput(result.path.endsWith(projectSeparator(result.path)) ? result.path : result.path + projectSeparator(result.path));
    }).catch(failure => { if (current) setError(failure instanceof Error ? failure.message : 'Couldn’t read folders.'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [employeeId, deviceId, supported, creating]);
  useEffect(() => {
    if (!creating || !supported || !query.parent) return;
    let current = true;
    const known = cache.current.get(query.parent);
    if (known) { setDirectory(known); setLoading(false); return; }
    setLoading(true);
    const timer = setTimeout(() => {
      void browseProject(employeeId, query.parent, deviceId).then(result => {
        if (!current) return;
        cache.current.set(query.parent!, result); cache.current.set(result.path, result);
        setDirectory(result); setError('');
      }).catch(failure => { if (current) { setDirectory(undefined); setError(failure instanceof Error ? failure.message : 'Couldn’t read this folder.'); } })
        .finally(() => { if (current) setLoading(false); });
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [employeeId, deviceId, query.parent, supported, creating]);
  const suggestionDirectory = !query.parent || cache.current.get(query.parent) === directory ? directory : undefined;
  const suggestions = suggestionDirectory?.directories.filter(folder => folder.name.toLocaleLowerCase().startsWith(query.prefix.toLocaleLowerCase())) ?? [];
  const complete = (path: string) => {
    setInput(path.endsWith(projectSeparator(path)) ? path : path + projectSeparator(path));
    setHighlight(-1); setError('');
  };
  const choose = async (path = input.trim(), picked?: SharedProject) => {
    if (saving || !path) return;
    const registered = picked ?? teamProjects.find(project => project.path === path && project.enabled && isVisibleRegisteredProject(project));
    if (!registered && !supported) return;
    if (!registered && !isVisibleProjectDirectory(path)) { setError('Choose a project folder outside system folders.'); return; }
    setSaving(true); setError('');
    try {
      const resolved = registered ?? await browseProject(employeeId, path, deviceId);
      if (!alive.current) return;
      onSelect(resolved.path, registered);
      if (!embedded) onClose();
    } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'Couldn’t add this folder.'); }
    finally { if (alive.current) setSaving(false); }
  };
  const matches = (path: string, name = projectName(path)) => `${name} ${path}`.toLocaleLowerCase().includes(search.toLocaleLowerCase());
  const cards = new Map<string, SharedProject>();
  for (const project of teamProjects) {
    if (!project.enabled || !isVisibleRegisteredProject(project)) continue;
    const current = cards.get(project.id);
    if (!current || project.path === value ||
      current.path !== value && (project.enabled && !current.enabled || !project.requires_mount && current.requires_mount)) {
      cards.set(project.id, project);
    }
  }
  // Saved paths rank catalog entries but cannot reintroduce removed projects or private mounts.
  const recentOrder = new Map(projects.map((path, index) => [path, index]));
  const shared = [...cards.values()].filter(project => matches(project.path, project.name));
  if (!onAddProject) shared.sort((a, b) =>
    (recentOrder.get(a.path) ?? projects.length) - (recentOrder.get(b.path) ?? projects.length));
  const sharedLabel = onAddProject ? 'Synced projects' : 'Team projects';
  // A synced follower's catalog path is a private placeholder until the share opens; never show it.
  const projectLocation = (path: string, mountedPath?: string) =>
    mountedPath ?? (isVisibleProjectDirectory(path) ? path : 'Synced from its source computer');
  const projectRow = (project: SharedProject) => {
    const { path, name, enabled, mountedPath } = project;
    return <button key={project.id} type="button" title={projectLocation(path, mountedPath)}
      aria-pressed={path === value || mountedPath === value} disabled={saving || (!enabled && !supported)} onClick={() => void choose(path, project)}
      className="flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-[var(--aglit-color-raised)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500">
      <Folder className="h-4 w-4 shrink-0 text-[var(--aglit-color-secondary)]" />
      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{name}{enabled ? '' : ' (paused)'}</span><MiddleEllipsis text={projectLocation(path, mountedPath)} className="block text-xs text-[var(--aglit-color-secondary)]" /></span>
      {(path === value || mountedPath === value) && <Check className="h-4 w-4 shrink-0" aria-label="Current project" />}
    </button>;
  };
  const content = <div className="space-y-4 text-[var(--aglit-color-text)]">
      {!creating && <label className="flex items-center gap-2 rounded-lg border border-[var(--aglit-color-border)] px-3 focus-within:ring-2 focus-within:ring-neutral-400"><Search size={16} className="shrink-0 text-[var(--aglit-color-secondary)]" /><input aria-label="Search projects" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search projects…" className="min-h-11 min-w-0 flex-1 bg-transparent text-base outline-none" /></label>}
      {!creating && !!shared.length && <section className="space-y-2" aria-label={sharedLabel}><p className="text-xs font-semibold">{sharedLabel}</p><VirtualList items={shared} itemKey={project => project.id} estimatedHeight={56}>{projectRow}</VirtualList></section>}
      {!creating && !teamProjects.length && loadingTeamProjects && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Loading projects…</p>}
      {!creating && !loadingTeamProjects && !shared.length && !teamError && <p className="text-sm text-[var(--aglit-color-secondary)]">{search ? 'No matching projects.' : onAddProject ? 'No synced projects yet.' : 'Add a project to start chats there.'}</p>}
      {preferenceError && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">{preferenceError}</p>}
      {!creating && <ProjectConfirmationPrompt />}
      {teamError && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">{teamError}</p>}
      {!creating && supported === false && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">Connect to a computer that supports folder browsing to add an existing folder.</p>}
      {!creating && saving && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">Opening project…</p>}
      {!creating && error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
      {!creating && !embedded && <>
        <div className="flex justify-end gap-2"><button type="button" className={button} onClick={onClose}>Cancel</button><button ref={addButton} type="button" className={button} style={primaryButtonStyle} onClick={onAddProject ?? (() => setCreating(true))}>Add project</button></div>
      </>}
      {creating && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void choose(); }}>
        <p className="text-sm text-[var(--aglit-color-secondary)]">Choose an existing folder.</p>
        <label htmlFor={listId + '-input'} className="block text-xs font-medium">Folder path</label>
        <input id={listId + '-input'} role="combobox" aria-autocomplete="list" aria-expanded={suggestions.length > 0} aria-controls={listId}
          aria-activedescendant={highlight >= 0 && suggestions[highlight] ? listId + '-' + highlight : undefined}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus
          value={input} maxLength={4096} disabled={saving} placeholder="Type a directory path…"
          onChange={event => { setInput(event.target.value); setHighlight(-1); setError(''); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' && suggestions.length) { event.preventDefault(); setHighlight(index => (index + 1) % suggestions.length); }
            else if (event.key === 'ArrowUp' && suggestions.length) { event.preventDefault(); setHighlight(index => index <= 0 ? suggestions.length - 1 : index - 1); }
            else if ((event.key === 'Tab' || event.key === 'Enter' && highlight >= 0) && suggestions.length) {
              event.preventDefault(); complete(suggestions[highlight >= 0 ? highlight : 0].path);
            }
          }} className="w-full rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-3 py-2.5 text-base text-[var(--aglit-color-text)] focus:outline-none focus:ring-2 focus:ring-neutral-400" />
        <p className="text-xs text-[var(--aglit-color-secondary)]">Type to find folders. Use ↑ ↓ and Tab to complete a path, or tap a folder.</p>
        {supported === false && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">Connect to a computer that supports folder browsing to add a project.</p>}
        {error && <p role="alert" className="break-words text-xs text-[var(--aglit-color-danger)]">{error}</p>}
        {directory && <button type="button" className={`${button} inline-flex items-center gap-2`} disabled={saving || directory.parent === directory.path} onClick={() => complete(directory.parent)}><ArrowUp className="h-3 w-3" />Parent folder</button>}
        <ul id={listId} role="listbox" aria-label="Folder suggestions" aria-busy={loading} className="max-h-56 overflow-y-auto rounded-lg border border-[var(--aglit-color-border)]">
          {suggestions.map((folder, index) => <li key={folder.path} id={listId + '-' + index} role="option" aria-selected={highlight === index}>
            <button type="button" disabled={saving} onPointerDown={event => event.preventDefault()} onClick={() => complete(folder.path)}
              className={`flex min-h-11 w-full items-center gap-2 px-3 py-2.5 text-left text-sm hover:bg-[var(--aglit-color-raised)] ${highlight === index ? 'bg-[var(--aglit-color-raised)]' : ''}`}><Folder className="h-4 w-4 shrink-0" /><MiddleEllipsis text={folder.name} className="flex-1" /></button>
          </li>)}
          {loading && <li role="presentation" className="p-3 text-xs text-[var(--aglit-color-secondary)]">Finding folders…</li>}
          {!loading && supported && !suggestions.length && <li role="presentation" className="p-3 text-xs text-[var(--aglit-color-secondary)]">No matching subfolders. You can still add the directory you entered.</li>}
        </ul>
        {directory?.truncated && <p className="text-xs text-[var(--aglit-color-secondary)]">Some folders are omitted. Type a more specific directory path.</p>}
        <div className="flex justify-end gap-2"><button type="button" className={button} disabled={saving} onClick={() => embedded ? onClose() : setCreating(false)}>Back</button><button type="submit" className={button} style={primaryButtonStyle} disabled={saving || !supported || !input.trim()}>{saving ? 'Adding…' : 'Add project'}</button></div>
      </form>}
    </div>;
  return embedded ? content : <Dialog isOpen onClose={() => { if (!saving) onClose(); }} title={creating ? 'Add project' : 'Choose a project'} maxWidth="lg" showHeaderIcon={false}
    description={creating ? 'Choose a folder for the project.' : onAddProject ? 'Choose a synced project or add one from a computer.' : 'Choose a synced project or add a folder from this computer.'}>{content}</Dialog>;
}
