import { accountServerFetch, browserAccountServerOrigin } from '../../config/browserAccountServer';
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
import { downloadTeamPasswordFile, listTeamPasswords, revealSettingsPassword, saveTeamPassword, updateSettingsPassword } from './password-settings-source';
import { teamManagementBrowser } from '../../management/teams/browser';
import { mountTeamAccountPool } from './TeamAccountPoolSettings';
import { mountTeamFolders } from './TeamFoldersSettings';
import { pipelineShell } from '../../management/pipelines';
import { pipelineBrowser } from '../../management/pipelines/browser';
import { mountPipelineRemote } from '../../management/pipelines/remote-browser.mjs';
import { requestScopedRemoteRaw } from '../../api/scoped-remote-request';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { getRemoteUserEmail, PUBLIC_CHAT_AUTH_CHANGED_EVENT } from '../../config/api-auth-storage';
import { useEmployeeConnectionWarnings } from '../../hooks/useEmployeeConnectionWarnings';
import type { RemoteHeaderDeviceOption } from '../aglit/RemoteDeviceSelector';
import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';

/** The existing administration views share the app's origin, session and device-key store. */
export function ManagementSettings({ view }: { view: 'teams' | 'pipelines' }) {
  const [securityChange,setSecurityChange] = useState<{snapshot:TeamSecuritySnapshot;required:boolean;teamName:string;resolve:(value:TeamSecuritySnapshot)=>void;reject:(error:Error)=>void}|null>(null);
  const container = useRef<HTMLDivElement>(null);
  const [enrollingTeam, setEnrollingTeam] = useState<{ id: string; name: string } | null>(null);
  const account = getRemoteUserEmail();
  const [teamDevices, setTeamDevices] = useState<{ account: typeof account; devices: RemoteHeaderDeviceOption[] } | null>(null);
  const connectionWarnings = useEmployeeConnectionWarnings(teamDevices?.account === account ? teamDevices?.devices : undefined);
  const warningsRef = useRef(connectionWarnings);
  warningsRef.current = connectionWarnings;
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
    compact.textContent = ':host{display:block;--ink:#171717;--muted:#737373;--line:#e5e5e5;--accent:#171717;--surface:#fff;--bg:#fff;font-family:inherit;font-size:12px;line-height:1.5;color:var(--ink)}main{max-width:none;margin:0;padding:0}header{gap:12px;flex-wrap:wrap}h1{font-size:16px}#team-console{display:none}';
    root.append(compact, documentModel.querySelector('main')!.cloneNode(true));
    const components = () => managementComponents(root);
    if (view === 'pipelines') {
      const connection = mountPipelineRemote(root, { executeTool, requestScopedRemoteRaw, scopeIdentity: () => JSON.stringify([getRemoteUserEmail(), useRemoteScopeStore.getState().cacheEpoch]),
        connectionWarning: id => warningsRef.current.get(id) });
      const dispose = pipelineBrowser([], components, root);
      return () => { dispose(); connection.dispose(); root.replaceChildren(); };
    }
    let active = true;
    const controller = new AbortController();
    let teamView: AbortController | undefined;
    let selected: string | null = null;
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
      status.textContent = 'Loading teams…';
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
        mountFolders: mountTeamFolders,
        mountAccountPool: mountTeamAccountPool,
        mountCustomModels: (host, team, signal) => mountTeamAccountPool(host, team, signal, true),
        mountPasswords: (host, team, signal, onCount) => mountPasswordList(host, {
          sharedOnly: true, signal, onCount,
          load: requestSignal => listTeamPasswords(team.teamId, team.agents, team.canManage, requestSignal),
          saveNew: team.canManage ? (source, value, requestSignal) => saveTeamPassword(team.teamId, source, value, requestSignal) : undefined,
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
      }).finally(() => {
        if (current()) status.textContent = '';
      });
    };
    (root.querySelector('#team-back') as HTMLAnchorElement).onclick = event => {
      event.preventDefault();
      selectTeam(null);
    };
    window.addEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, () => {
      teamView?.abort();
      root.querySelector('#teams')?.replaceChildren();
      selected = null;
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
  }, [view]);
  return <div className="space-y-4">
    {securityChange&&<TeamSecurityChange snapshot={securityChange.snapshot} required={securityChange.required}
      teamLabel={teamLabel(securityChange.snapshot.teamId, securityChange.teamName)}
      onClose={()=>{securityChange.reject(Error('Security change dialog closed. Any verified request remains pending.'));setSecurityChange(null);}}
      onComplete={value=>{securityChange.resolve(value);setSecurityChange(null);}}/>}
    {view === 'teams' && enrollingTeam && <TeamDeviceEnrollment key={enrollingTeam.id} teamId={enrollingTeam.id}
      teamLabel={teamLabel(enrollingTeam.id, enrollingTeam.name)} onClose={() => setEnrollingTeam(null)} />}
    <div ref={container} className="min-w-0" /></div>;
}
