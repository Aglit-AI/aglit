import { accountServerFetch, browserAccountServerOrigin } from '../../config/browserAccountServer';
import { isElectronDesktopContext } from '../../config/electron-desktop-context';
import { isPrivateNativeRuntimeView } from '../../api/private-native-runtime';
import { resolvePublicAccountOrigin } from '../../config/publicAccountOrigin';
import { executeTool } from '../../hooks/useToolsAPI';
import { createTeamAccessClient, formatTeamDisplayName } from '@aglit-ai/runtime-api/provider/teams';
import { getRemotePublicApiAuthHeaders } from '../../config/api';
import { TeamSecurityChange } from './TeamSecurityChange';
import { readTeamSecurity, type TeamSecuritySnapshot } from '../../utils/teamSecurity';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client';
import { useEffect, useRef, useState } from 'react';
import { TeamDeviceEnrollment } from './TeamDeviceEnrollment';
import { managementComponents } from '../../../../shared-ui/src/management';
import { teamManagementShell } from '../../management/teams';
import { mountPasswordList } from './password-list';
import { countTeamPasswords, downloadTeamPasswordFile, listTeamPasswords, revealSettingsPassword, saveTeamPassword, updateSettingsPassword } from './password-settings-source';
import { teamManagementBrowser, type TeamPasswordCount } from '../../management/teams/browser';
import { mountTeamAccountPool } from './TeamAccountPoolSettings';
import { mountTeamFolders, readTeamFolderGroups } from './TeamFoldersSettings';
import { mountTeamSessions, type LoadTeamSessions } from './TeamSessionsSettings';
import { pipelineShell } from '../../management/pipelines';
import { pipelineBrowser } from '../../management/pipelines/browser';
import { mountPipelineRemote } from '../../management/pipelines/remote-browser.mjs';
import { requestScopedRemoteRaw } from '../../api/scoped-remote-request';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { getRemoteUserEmail, PUBLIC_CHAT_AUTH_CHANGED_EVENT } from '../../config/api-auth-storage';
import { useEmployeeConnectionWarnings } from '../../hooks/useEmployeeConnectionWarnings';
import type { RemoteHeaderDeviceOption } from '../aglit/RemoteDeviceSelector';
import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { beginTopLoading } from '../ui/top-loading-bar';
import { ModelAccountSetup, openModelAccountSetupDesktop } from '../chat/shared/ChatModelPicker';
import { Dialog } from '../Dialog';
import { useNativeLocalDeviceId } from '../../hooks/useNativeLocalDeviceId';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

const PLATFORM_NAMES: Record<string, string> = { mac: 'Mac', win: 'Windows', linux: 'Linux', ios: 'iPhone', android: 'Android' };
/** A computer's own registered name, then its employee and platform: "Mac mini · Ada · Mac". */
function computerPickerLabel(device: RemoteHeaderDeviceOption | undefined, employeeName: string) {
  const specs = device?.specs;
  const own = (specs?.modelName || specs?.marketingName || specs?.productName || specs?.model || '').trim();
  const platform = device?.platform ? PLATFORM_NAMES[device.platform] : undefined;
  return [own || platform || 'Computer', employeeName.trim(), own && platform && !own.includes(platform) ? platform : '']
    .filter((part, index, parts) => part && parts.indexOf(part) === index).join(' · ');
}

/** The existing administration views share the app's origin, session and device-key store. */
export function ManagementSettings({ view, pipelineProjectId, pipelineDeviceId }: {
  view: 'teams' | 'pipelines'; pipelineProjectId?: string; pipelineDeviceId?: string;
}) {
  const [securityChange,setSecurityChange] = useState<{snapshot:TeamSecuritySnapshot;required:boolean;teamName:string;resolve:(value:TeamSecuritySnapshot)=>void;reject:(error:Error)=>void}|null>(null);
  const container = useRef<HTMLDivElement>(null);
  const [enrollingTeam, setEnrollingTeam] = useState<{ id: string; name: string } | null>(null);
  const [modelSetup, setModelSetup] = useState<{ deviceId: string; employeeId: string; close: () => void } | null>(null);
  const account = getRemoteUserEmail();
  const [teamDevices, setTeamDevices] = useState<{ account: typeof account; devices: RemoteHeaderDeviceOption[] } | null>(null);
  const connectionWarnings = useEmployeeConnectionWarnings(teamDevices?.account === account ? teamDevices?.devices : undefined);
  const warningsRef = useRef(connectionWarnings);
  warningsRef.current = connectionWarnings;
  const devicesRef = useRef<RemoteHeaderDeviceOption[]>([]);
  devicesRef.current = teamDevices?.account === account ? teamDevices.devices : [];
  const localDeviceRef = useRef<string | null>(null);
  localDeviceRef.current = useNativeLocalDeviceId();
  useEffect(() => {
    container.current?.shadowRoot?.dispatchEvent(new Event('aglit:team-connection-status'));
  }, [connectionWarnings]);
  const [teamOwners, setTeamOwners] = useState<{ account: typeof account; emails: Map<string, string> } | null>(null);
  const teamLabel = (id: string, name: string) =>
    formatTeamDisplayName(name, teamOwners && teamOwners.account === account ? teamOwners.emails.get(id) : undefined);
  useEffect(() => {
    if (view !== 'teams') return;
    let active = true;
    void loadRemoteDeviceInventory().then(inventory => {
      if (!active) return;
      const emails = new Map(inventory.devices.flatMap(({ employeeTeam: team }) =>
        team?.ownerEmail ? [[team.id, team.ownerEmail] as const] : []));
      setTeamOwners({ account, emails });
      setTeamDevices({ account, devices: inventory.devices });
    }).catch(() => {});
    return () => { active = false; };
  }, [view, account]);
  useEffect(() => {
    if (!container.current) return;
    const root = container.current.shadowRoot ?? container.current.attachShadow({ mode: 'open' });
    const html = view === 'teams' ? teamManagementShell('settings') : pipelineShell('settings', []);
    const documentModel = new DOMParser().parseFromString(html, 'text/html');
    root.replaceChildren();
    // Reuse trusted authored markup/styles; startup scripts are replaced by owned module lifecycles.
    for (const style of documentModel.querySelectorAll('style')) root.append(style.cloneNode(true));
    const compact = document.createElement('style');
    compact.textContent = ':host{display:block;--ink:var(--aglit-color-text);--muted:var(--aglit-color-secondary);--line:var(--aglit-color-border);--accent:var(--aglit-color-primary);--surface:var(--aglit-color-surface);--bg:var(--aglit-color-canvas);--soft:var(--aglit-color-raised);color-scheme:inherit;font-family:inherit;font-size:12px;line-height:1.5;color:var(--ink)}main{max-width:none;margin:0;padding:0;color:var(--aglit-color-text)}header{gap:12px;flex-wrap:wrap}h1{font-size:16px}#team-console{display:none}';
    root.append(compact, documentModel.querySelector('main')!.cloneNode(true));
    const components = () => managementComponents(root);
    if (view === 'pipelines') {
      if (!pipelineProjectId) return;
      const connection = mountPipelineRemote(root, { executeTool, requestScopedRemoteRaw, scopeIdentity: () => JSON.stringify([getRemoteUserEmail(), useRemoteScopeStore.getState().cacheEpoch]),
        connectionWarning: id => warningsRef.current.get(id) }, { projectId: pipelineProjectId, deviceId: pipelineDeviceId });
      const dispose = pipelineBrowser([], components, root);
      return () => { dispose(); connection.dispose(); root.replaceChildren(); };
    }
    let active = true;
    const controller = new AbortController();
    let teamView: AbortController | undefined;
    let selected: string | null = null;
    const countScope = () => JSON.stringify([getRemoteUserEmail(), useRemoteScopeStore.getState().cacheEpoch,
      resolvePublicAccountOrigin(window.location.origin), browserAccountServerOrigin()]);
    let cacheScope = countScope();
    const passwordCounts = new Map<string, { roster: string; value: TeamPasswordCount; expires: number }>();
    let folderCounts: { counts: Map<string, number>; expires: number } | undefined;
    const clearCounts = () => { passwordCounts.clear(); folderCounts = undefined; };
    const rosterKey = (team: Parameters<typeof mountTeamFolders>[1]) => JSON.stringify(team.agents.map(agent => agent.deviceId).sort());
    const rememberPasswordCount = (team: Parameters<typeof mountTeamFolders>[1], value: TeamPasswordCount) => {
      passwordCounts.set(team.teamId, { roster: rosterKey(team), value, expires: performance.now() + (value.incomplete ? 5000 : 30000) });
    };
    let navigationFocus: { selected: string | null; previous: string | null } | undefined;
    const selectTeam = (id: string | null) => {
      navigationFocus = { selected: id, previous: selected };
      selected = id;
      refresh();
    };
    const status = root.querySelector('#sync-state')!;
    const refresh = () => {
      if (!active) return;
      teamView?.abort();
      const viewController = teamView = new AbortController();
      const viewSignal = AbortSignal.any([controller.signal, viewController.signal]);
      const current = () => active && !viewSignal.aborted;
      const scope = countScope();
      if (cacheScope !== scope) { clearCounts(); cacheScope = scope; }
      const countsCurrent = () => current() && countScope() === scope;
      let folderRequest: Promise<Map<string, number>> | undefined;
      status.textContent = '';
      const endLoading = beginTopLoading(viewSignal);
      root.querySelector('#message')!.textContent = '';
      const origin = resolvePublicAccountOrigin(window.location.origin);
      const accountServer = browserAccountServerOrigin();
      const transport = accountServer ? accountServerFetch(accountServer) : fetch;
      const fetchTeam: typeof fetch = (path, init) => {
        if (typeof path !== 'string' || !path.startsWith('/api/') ||
            accountServer !== browserAccountServerOrigin() || origin !== resolvePublicAccountOrigin(window.location.origin)) {
          throw Error('Team account server changed. Refresh Teams.');
        }
        const url = new URL(path, origin);
        if (url.origin !== origin) throw Error('Invalid team API route.');
        return transport(url, { ...init, credentials: 'include', redirect: 'error' });
      };
      void teamManagementBrowser(components, root, getRemotePublicApiAuthHeaders, '/api' + GENERATED_PUBLIC_API_ROUTE_SPECS['/team/access'].pathTemplate, current, viewSignal, { selected, select: selectTeam, connect: (id, name) => setEnrollingTeam({ id, name }),
        connectionWarning: id => warningsRef.current.get(id),
        computerLabel: (deviceId, employeeName) =>
          computerPickerLabel(devicesRef.current.find(device => device.deviceId === deviceId), employeeName),
        currentDeviceId: () => localDeviceRef.current,
        modelPoolWarning: async (teamId, deviceId, signal) => {
          const pool = await createDesktopPublicApiClient().invoke('/team/account-pool', { teamId },
            { signal: AbortSignal.any([signal, viewSignal, AbortSignal.timeout(15000)]) });
          const hosted = pool.accounts.filter(entry => entry.deviceId === deviceId).length;
          return hosted ? 'This computer hosts ' + hosted + (hosted === 1 ? ' account or model' : ' accounts or models') +
            ' in Personal Team’s shared model pool. Moving it to the new team changes who can use ' + (hosted === 1 ? 'it' : 'them') + '.' : undefined;
        },
        rosterLabels: isElectronDesktopContext() || isPrivateNativeRuntimeView() ? undefined : {
          title: 'SI Team', empty: 'No SI employees yet.',
        },
        mountFolders: mountTeamFolders,
        // Same authenticated team transport as the other team tabs; the generic client is not wired for team routes here.
        mountSessions: (host, team, signal) => mountTeamSessions(host, team, signal, async (sessionTeam, requestSignal) => {
          const response = await fetchTeam('/api' + GENERATED_PUBLIC_API_ROUTE_SPECS['/team/sessions'].pathTemplate +
            '?teamId=' + encodeURIComponent(sessionTeam.teamId), { headers: getRemotePublicApiAuthHeaders(), signal: requestSignal });
          const data = await response.json().catch(() => ({})) as { error?: string; members?: unknown };
          if (!response.ok || !Array.isArray(data.members)) throw Error(data.error || `Team sessions unavailable (${response.status})`);
          return data as Awaited<ReturnType<LoadTeamSessions>>;
        }),
        loadFolderCount: (team, signal) => {
          if (countsCurrent() && folderCounts && folderCounts.expires > performance.now()) return folderCounts.counts.get(team.teamId) ?? 0;
          folderRequest ??= readTeamFolderGroups(viewSignal).then(groups => {
            const counts = new Map<string, number>();
            for (const { team_id: teamId } of groups) {
              if (teamId) counts.set(teamId, (counts.get(teamId) ?? 0) + 1);
            }
            if (countsCurrent()) folderCounts = { counts, expires: performance.now() + 30000 };
            return counts;
          });
          return folderRequest.then(counts => {
            signal.throwIfAborted();
            if (!countsCurrent()) throw Error('Team account changed.');
            return counts.get(team.teamId) ?? 0;
          });
        },
        loadPasswordCount: (team, signal) => {
          const cached = passwordCounts.get(team.teamId);
          if (countsCurrent() && cached?.roster === rosterKey(team) && cached.expires > performance.now()) return cached.value;
          return countTeamPasswords(team.teamId, team.agents, signal).then(value => {
            if (!countsCurrent()) throw Error('Team account changed.');
            rememberPasswordCount(team, value);
            return value;
          });
        },
        mountModels: (host, team, signal) => mountTeamAccountPool(host, team, signal, async (device, refreshModels) => {
          const inventory = await loadRemoteDeviceInventory();
          if (signal.aborted || !countsCurrent()) return;
          const target = inventory.devices.find(item => item.deviceId === device.deviceId);
          if (!target?.employeeId) throw Error('This employee is unavailable. Refresh Teams and try again.');
          const clear = () => setModelSetup(value => value?.close === close ? null : value);
          const close = () => {
            signal.removeEventListener('abort', clear);
            clear();
            refreshModels();
          };
          signal.addEventListener('abort', clear, { once: true });
          setModelSetup({ deviceId: target.deviceId, employeeId: target.employeeId, close });
        }),
        mountPasswords: (host, team, signal, onCount) => mountPasswordList(host, {
          sharedOnly: true, signal, onCount: (count, incomplete) => {
            if (count !== null && countsCurrent()) rememberPasswordCount(team, { count, incomplete });
            onCount(count, incomplete);
          },
          load: requestSignal => listTeamPasswords(team.teamId, team.agents, team.canManage, requestSignal),
          saveNew: team.canManage ? async (source, value, requestSignal) => {
            await saveTeamPassword(team.teamId, source, value, requestSignal);
            if (countScope() === scope) passwordCounts.delete(team.teamId);
          } : undefined,
          download: team.canManage ? downloadTeamPasswordFile : undefined,
          reveal: revealSettingsPassword,
          update: updateSettingsPassword,
        }),
        securityStatus: team => readTeamSecurity(team.teamId,team.agents.map(agent=>agent.deviceId)),
        changeSecurity: (snapshot,required,teamName) => new Promise((resolve,reject)=>setSecurityChange({snapshot,required,teamName,resolve,reject})),
        saveTaskPrefix: async (team, prefix) => {
          const deviceId = team.managerDeviceId ?? team.agents[0]?.deviceId;
          if (!deviceId || !team.taskIds) throw Error('An enrolled team computer and current settings are required.');
          const result = await executeTool({ toolName: 'p1_employee', deviceId, args: { action: 'team_task_ids', team_id: team.teamId,
            prefix, expected_revision: team.taskIds.revision }, persistExecution: true,
            x_aglit_ai_tool_reason: 'Save the team task prefix' });
          if (!result.success || result.isError || result.deferred) {
            const error = result.error || 'Task prefix needs approval or could not be confirmed. Check the original action before retrying.';
            throw Error(/Invalid arguments|not available|Unknown action/.test(error)
              ? 'Update this team computer before saving task prefixes, then refresh these settings. Your change has not been saved.' : error);
          }
        },
        createTeam: async input => {
          const result = await executeTool({ toolName: 'p1_employee', deviceId: input.deviceId, args: { action: 'create_team', name: input.name,
            request_id: input.requestId }, persistExecution: true,
            x_aglit_ai_tool_reason: 'Create the requested team on the selected computer' });
          if (!result.success || result.isError || result.deferred) throw Error(result.error || 'Team setup needs approval or could not be confirmed. Check the original action before retrying.');
          return (result.data as { team_id: string }).team_id;
        } }, createTeamAccessClient, fetchTeam).then(() => {
        if (!current() || !navigationFocus) return;
        const { selected: detail, previous } = navigationFocus;
        navigationFocus = undefined;
        if (detail) {
          root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
          return;
        }
        const previousRow = [...root.querySelectorAll<HTMLElement>('summary[data-team-id]')]
          .find(row => row.dataset.teamId === previous && !row.closest('details')?.hidden);
        (previousRow ?? root.querySelector<HTMLElement>('[aria-label="Find access"]'))?.focus();
      }).catch(error => {
        if (current()) root.querySelector('#message')!.textContent = error instanceof Error ? error.message : 'Unable to load teams.';
      }).finally(endLoading);
    };
    (root.querySelector('#team-back') as HTMLAnchorElement).onclick = event => {
      event.preventDefault();
      selectTeam(null);
    };
    window.addEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, () => {
      teamView?.abort();
      clearCounts();
      root.querySelector('#teams')?.replaceChildren();
      selected = null;
      navigationFocus = undefined;
      refresh();
    }, { signal: controller.signal });
    window.addEventListener('aglit-projects-changed', () => {
      folderCounts = undefined;
      if (selected === null) refresh();
    }, { signal: controller.signal });
    refresh();
    return () => {
      active = false;
      controller.abort();
      for (const dialog of root.querySelectorAll('dialog')) (dialog as HTMLDialogElement).close();
      root.replaceChildren();
    };
  }, [view, pipelineProjectId, pipelineDeviceId]);
  return <div className="space-y-4">
    {modelSetup && <Dialog isOpen title="Add accounts or models" maxWidth="lg" zIndex={100016} showHeaderIcon={false}
      className="bg-white text-neutral-950" contentClassName="bg-white text-neutral-950" onClose={modelSetup.close}>
      <div className="p-5">
        <ModelAccountSetup employeeId={modelSetup.employeeId} deviceId={modelSetup.deviceId} remoteDevice
          onRemoteSignInOpened={() => {
            modelSetup.close();
            openModelAccountSetupDesktop(modelSetup.employeeId, modelSetup.deviceId);
          }} />
      </div>
    </Dialog>}
    {securityChange&&<TeamSecurityChange snapshot={securityChange.snapshot} required={securityChange.required}
      teamLabel={teamLabel(securityChange.snapshot.teamId, securityChange.teamName)}
      onClose={()=>{securityChange.reject(Error('Security change dialog closed. Any verified request remains pending.'));setSecurityChange(null);}}
      onComplete={value=>{securityChange.resolve(value);setSecurityChange(null);}}/>}
    {view === 'teams' && enrollingTeam && <TeamDeviceEnrollment key={enrollingTeam.id} teamId={enrollingTeam.id}
      teamLabel={teamLabel(enrollingTeam.id, enrollingTeam.name)} onClose={() => setEnrollingTeam(null)} />}
    <div ref={container} className="min-w-0" /></div>;
}
