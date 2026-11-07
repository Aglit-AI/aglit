import { executeTool } from '../../hooks/useToolsAPI';
import { createTeamAccessClient } from '@aglit-ai/runtime-api/provider/teams';
import { getRemotePublicApiAuthHeaders } from '../../config/api';
import { TeamSecurityChange } from './TeamSecurityChange';
import { readTeamSecurity, type TeamSecuritySnapshot } from '../../utils/teamSecurity';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client';
import { useEffect, useRef, useState } from 'react';
import { TeamDeviceEnrollment } from './TeamDeviceEnrollment';
import { managementComponents } from '../../../../shared-ui/src/management';
import { teamManagementShell } from '../../management/teams';
import { teamManagementBrowser } from '../../management/teams/browser';
import { pipelineShell } from '../../management/pipelines';
import { pipelineBrowser } from '../../management/pipelines/browser';
import { mountPipelineRemote } from '../../management/pipelines/remote-browser.mjs';
import { requestScopedRemoteJson, requestScopedRemoteRaw } from '../../api/scoped-remote-request';

/** The existing administration views share the app's origin, session and device-key store. */
export function ManagementSettings({ view }: { view: 'teams' | 'pipelines' }) {
  const [securityChange,setSecurityChange] = useState<{snapshot:TeamSecuritySnapshot;required:boolean;resolve:(value:TeamSecuritySnapshot)=>void;reject:(error:Error)=>void}|null>(null);
  const container = useRef<HTMLDivElement>(null);
  const [enrollingTeam, setEnrollingTeam] = useState<string | null>(null);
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
      const connection = mountPipelineRemote(root, getRemotePublicApiAuthHeaders, { requestScopedRemoteJson, requestScopedRemoteRaw });
      const dispose = pipelineBrowser([], components, root);
      return () => { dispose(); connection.dispose(); root.replaceChildren(); };
    }
    let active = true;
    const controller = new AbortController();
    let selected: string | null = null;
    const refresh = () => {
      if (!active) return;
      void teamManagementBrowser(components, root, getRemotePublicApiAuthHeaders, '/api' + GENERATED_PUBLIC_API_ROUTE_SPECS['/team/access'].pathTemplate, () => active, controller.signal, { selected, select: id => { selected = id; refresh(); }, connect: setEnrollingTeam,
        securityStatus: team => readTeamSecurity(team.teamId,team.agents.map(agent=>agent.deviceId)),
        changeSecurity: (snapshot,required) => new Promise((resolve,reject)=>setSecurityChange({snapshot,required,resolve,reject})),
        setupOptions: async () => {
          const result = await executeTool({ toolName: 'p1_employee', args: { action: 'team_setup_options' }, persistExecution: false,
            x_aglit_ai_tool_reason: 'Read available team workspaces' });
          if (!result.success || result.isError) throw Error(result.error || 'Unable to load team workspaces.');
          return (result.data as { workspaces: { id: string; name: string }[] }).workspaces;
        },
        createTeam: async input => {
          const result = await executeTool({ toolName: 'p1_employee', args: { action: 'create_team', name: input.name,
            workspace_id: input.workspaceId, request_id: input.requestId }, persistExecution: true,
            x_aglit_ai_tool_reason: 'Create the requested team on this computer' });
          if (!result.success || result.isError || result.deferred) throw Error(result.error || 'Team setup needs approval or could not be confirmed. Check the original action before retrying.');
          return (result.data as { team_id: string }).team_id;
        } }, createTeamAccessClient).catch(error => {
        if (active) root.querySelector('#message')!.textContent = error instanceof Error ? error.message : 'Unable to load teams.';
      });
    };
    root.querySelector('#refresh')!.addEventListener('click', refresh);
    (root.querySelector('#team-back') as HTMLAnchorElement).onclick = event => { event.preventDefault(); selected = null; refresh(); };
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
      onClose={()=>{securityChange.reject(Error('Security change dialog closed. Any verified request remains pending.'));setSecurityChange(null);}}
      onComplete={value=>{securityChange.resolve(value);setSecurityChange(null);}}/>}
    {view === 'teams' && enrollingTeam && <TeamDeviceEnrollment key={enrollingTeam} teamId={enrollingTeam} onClose={() => setEnrollingTeam(null)} />}
    <div ref={container} className="min-w-0" /></div>;
}
