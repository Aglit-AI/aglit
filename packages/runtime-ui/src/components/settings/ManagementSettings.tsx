import { accountServerFetch, browserAccountServerOrigin } from '../../config/browserAccountServer';
import { isElectronDesktopContext } from '../../config/electron-desktop-context';
import { isPrivateNativeRuntimeView } from '../../api/private-native-runtime';
import { resolvePublicAccountOrigin } from '../../config/publicAccountOrigin';
import { executeTool } from '../../hooks/useToolsAPI';
import { createTeamAccessClient, formatTeamDisplayName } from '@aglit-ai/runtime-api/provider/teams';
import { getRemotePublicApiAuthHeaders } from '../../config/api';
import { TeamSecurityChange } from './TeamSecurityChange';
import { admitTeamComputer, readTeamSecurity, type TeamSecuritySnapshot } from '../../utils/teamSecurity';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { TeamDeviceEnrollment } from './TeamDeviceEnrollment';
import { managementComponents } from '../../../../shared-ui/src/management';
import { teamManagementShell } from '../../management/teams';
import { mountPasswordList } from './password-list';
import { countTeamPasswords, downloadTeamPasswordFile, listTeamPasswords, revealSettingsPassword, saveTeamPassword, updateSettingsPassword } from './password-settings-source';
import { teamManagementBrowser, type TeamDialogTabs, type TeamPasswordCount } from '../../management/teams/browser';
import type { TeamOwnershipPrompt } from '../../management/teams/people';
import { mountTeamAccountPool } from './TeamAccountPoolSettings';
import { mountTeamProjects } from './TeamProjectsSettings';
import { mountTeamSessions } from './TeamSessionsSettings';
import { teamUi } from '../../edition';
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
import { Users } from 'lucide-react';
import { buildBrowserHostedLoginUrl } from '../../hooks/useAuth';
import { DialogTabs } from '../DialogTabs';
import { useNativeLocalDeviceId } from '../../hooks/useNativeLocalDeviceId';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

const PLATFORM_NAMES: Record<string, string> = { mac: 'Mac', win: 'Windows', linux: 'Linux', ios: 'iPhone', android: 'Android' };
type TeamDetail = { name: string; owner?: string; ownership?: TeamOwnershipPrompt; back: () => void };

export function TeamsDialog({ onClose }: { onClose: () => void }) {
  const [detail, setDetail] = useState<TeamDetail | null>(null);
  return <Dialog isOpen onClose={onClose} maxWidth="xl" className="settings-appearance-dialog"
    title={detail?.name ?? 'Teams'} headerIcon={<Users className="h-[18px] w-[18px]" />}
    onHeaderBack={detail?.back} headerBackLabel={detail ? 'Back to teams' : undefined}
    contentScrollable={false} contentClassName="flex flex-col px-4 py-4 sm:px-6 sm:py-6">
    {detail?.owner ? <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" data-team-detail-owner>
      <span className="truncate text-[var(--aglit-color-secondary)]" title={detail.owner}>{detail.owner}</span>
      {detail.ownership ? <>
        <span data-team-ownership-request>({detail.ownership.text})</span>
        {detail.ownership.actions.length ? <span className="ml-auto flex gap-2">
          {detail.ownership.actions.map(item => <OwnershipButton key={item.label} {...item} />)}
        </span> : null}
      </> : null}
    </div> : null}
    <p className="mb-4 text-sm text-[var(--aglit-color-secondary)]">
      People with access to a shared computer can use accounts left signed in. Sign out of Google and any other accounts you want to keep private.
    </p>
    <ManagementSettings view="teams" onTeamDetail={setDetail} />
  </Dialog>;
}

function OwnershipButton({ label, primary, run }: TeamOwnershipPrompt['actions'][number]) {
  const [busy, setBusy] = useState(false);
  return <button type="button" disabled={busy} onClick={() => { setBusy(true); void run().finally(() => setBusy(false)); }}
    className={`rounded-md px-3 py-1 text-sm font-medium ${primary ? 'bg-[var(--aglit-color-primary)] text-[var(--aglit-color-on-primary)]'
      : 'border border-[var(--aglit-color-border)]'} disabled:opacity-60`}>{busy ? label + '…' : label}</button>;
}

/** A computer's own registered name, then its employee and platform: "Mac mini · Ada · Mac". */
function computerPickerLabel(device: RemoteHeaderDeviceOption | undefined, employeeName: string) {
  const specs = device?.specs;
  const own = (specs?.modelName || specs?.marketingName || specs?.productName || specs?.model || '').trim();
  const platform = device?.platform ? PLATFORM_NAMES[device.platform] : undefined;
  return [own || platform || 'Computer', employeeName.trim(), own && platform && !own.includes(platform) ? platform : '']
    .filter((part, index, parts) => part && parts.indexOf(part) === index).join(' · ');
}

/** The existing administration views share the app's origin, session and device-key store. */
export function ManagementSettings({ view, pipelineProjectId, pipelineDeviceId, onTeamDetail }: {
  view: 'teams' | 'pipelines';
  pipelineProjectId?: string;
  pipelineDeviceId?: string;
  onTeamDetail?: (detail: TeamDetail | null) => void;
}) {
  const [securityChange,setSecurityChange] = useState<{snapshot:TeamSecuritySnapshot;required:boolean;teamName:string;resolve:(value:TeamSecuritySnapshot)=>void;reject:(error:Error)=>void}|null>(null);
  const container = useRef<HTMLDivElement>(null);
  const tabsContainer = useRef<HTMLDivElement>(null);
  const [teamTabs, setTeamTabs] = useState<TeamDialogTabs | null>(null);
  const activeTeamId = teamTabs?.teamId;
  const focusActiveTab = useCallback(() => {
    tabsContainer.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, []);
  useEffect(() => {
    if (activeTeamId) focusActiveTab();
  }, [activeTeamId, focusActiveTab]);
  const activeTeamTab = teamTabs?.value;
  useEffect(() => {
    if (view === 'teams') container.current?.parentElement?.scrollTo(0, 0);
  }, [view, activeTeamId, activeTeamTab]);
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
    if (onTeamDetail && view === 'teams') {
      root.querySelector('header')!.hidden = true;
      root.querySelector<HTMLElement>('#team-back')!.style.display = 'none';
    }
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
    const clearCounts = () => passwordCounts.clear();
    const rosterKey = (team: Parameters<typeof mountTeamProjects>[1]) => JSON.stringify(team.agents.map(agent => agent.deviceId).sort());
    const rememberPasswordCount = (team: Parameters<typeof mountTeamProjects>[1], value: TeamPasswordCount) => {
      passwordCounts.set(team.teamId, { roster: rosterKey(team), value, expires: performance.now() + (value.incomplete ? 5000 : 30000) });
    };
    let navigationFocus: { selected: string | null; previous: string | null } | undefined;
    const selectTeam = (id: string | null, name?: string) => {
      navigationFocus = { selected: id, previous: selected };
      selected = id;
      setTeamTabs(null);
      onTeamDetail?.(id === null ? null : { name: name ?? 'Team', back: () => selectTeam(null) });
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
        showTabs: setTeamTabs, focusActiveTab,
        signIn: () => window.location.assign(buildBrowserHostedLoginUrl('google', { reauthenticate: true })),
        showDetail: (name, owner, ownership) => onTeamDetail?.(name === null ? null : { name, owner, ownership, back: () => selectTeam(null) }),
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
        mountProjects: mountTeamProjects,
        mountSessions: mountTeamSessions,
        mountInviteLink: teamUi()?.mountInviteLink,
        people: teamUi()?.people,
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
        admitComputer: (team, deviceId) => admitTeamComputer(team, deviceId),
        saveAutopilot: async (team, enabled, signal) => {
          const deviceId = team.managerDeviceId ?? team.agents[0]?.deviceId;
          if (!deviceId || !team.canManage) throw Error('A team administrator and enrolled computer are required.');
          const { requestId } = await createDesktopPublicApiClient().invoke('/companies/teams/:teamId/autopilot-request',
            { teamId: team.teamId, enabled, expectedRevision: team.revision }, { signal });
          signal.throwIfAborted();
          const result = await executeTool({ toolName: 'p1_employee', deviceId, signal, persistExecution: false,
            args: { action: 'apply_team_autopilot', team_id: team.teamId, request_id: requestId },
            x_aglit_ai_tool_reason: 'Apply the team administrator’s Autopilot change' });
          if (!result.success || result.isError || result.deferred)
            throw Error(result.error || 'Team Autopilot could not be confirmed. Check the managing computer and reopen Teams.');
        },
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
          const inventory = await loadRemoteDeviceInventory();
          const manager = inventory.devices.find(device => device.deviceId === input.deviceId);
          if (!current() || !manager?.employeeId) throw Error('The managing computer requires a registered employee.');
          const team = await createDesktopPublicApiClient().invoke('/team/setup', {
            requestId: input.requestId, teamName: input.name, managerDeviceId: manager.deviceId,
            managerEmployeeId: manager.employeeId, deviceIds: [manager.deviceId],
          }, { signal: viewSignal });
          return team.teamId;
        } }, createTeamAccessClient, fetchTeam).then(() => {
        if (!current() || !navigationFocus) return;
        const { selected: detail, previous } = navigationFocus;
        navigationFocus = undefined;
        if (detail) return;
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
      onTeamDetail?.(null);
      setTeamTabs(null);
      navigationFocus = undefined;
      refresh();
    }, { signal: controller.signal });
    refresh();
    return () => {
      active = false;
      controller.abort();
      for (const dialog of root.querySelectorAll('dialog')) (dialog as HTMLDialogElement).close();
      root.replaceChildren();
    };
  }, [view, pipelineProjectId, pipelineDeviceId, onTeamDetail]);
  const content = <div ref={container} className="min-w-0" />;
  return <div ref={tabsContainer} className={view === 'teams' ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'space-y-4'}>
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
    {view === 'teams' ? <DialogTabs label="Team sections" scrollPanel value={teamTabs?.value ?? ''}
      items={teamTabs?.items ?? []} onChange={id => teamTabs?.select(id)}>
      {content}
    </DialogTabs> : content}
  </div>;
}
