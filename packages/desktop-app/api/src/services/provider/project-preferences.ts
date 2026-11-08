import {resolveProjectChoices, projectPreferencePrincipal, type Choice} from './project-preference-resolution';
import type {ToolExecutionContext} from '../tool/tool-provider-types';
import { stat, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { RuntimeApi } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { SystemSettingsService } from '../system-settings-service';
import { folderSync } from '../devices/folder-sync-service';
import { currentModelOwner } from './user-model-connections';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../../utils/public-api-client';

export async function projectPreferences(storage: FileStorageManager, args: Record<string,any>, context?: ToolExecutionContext) {
  const {action,employee_id:employeeId,team_id:teamId = ''} = args;
  if (!['get_project_preferences','select_project','get_team_projects'].includes(action) || typeof employeeId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(employeeId) || typeof teamId !== 'string' || teamId.length > 200 || /[\u0000\r\n]/.test(teamId) ||
    Object.keys(args).some(k => !['action','employee_id','team_id','path','x_aglit_ai_tool_reason','x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image'].includes(k)) ||
    action !== 'select_project' && args.path !== undefined) throw Error('Invalid project preference input');
  const owner = await currentModelOwner(storage);
  const principal = projectPreferencePrincipal(owner,context);
  const assertOwner = async () => {const now = await currentModelOwner(storage); if (now.ownerId !== owner.ownerId || now.sessionId !== owner.sessionId) throw Error('Project account changed');};
  if (!await container.resolve(EmployeeManagementService).getAgent(employeeId,{skipProviderHydration:true})) throw Error('Employee unavailable');
  const deviceId = getLocalSessionDeviceId();
  let folders: RuntimeApi.FolderSyncFolderView[] = [];
  let syncUnavailable = false;
  {
    const sync = folderSync(storage);
    const scope = await sync.scope(employeeId,deviceId);
    const settings = await sync.list(scope,teamId || undefined);
    const personal = teamId ? await sync.list(scope) : settings;
    folders = [...personal.folders,...settings.folders.filter(folder=>!personal.folders.some(value=>value.id===folder.id))];
    syncUnavailable = !!settings.account_error || !!personal.account_error;
  }
  const teamProjects = folders.filter(folder => folder.account_group_id).map(folder => ({id:folder.id,name:folder.name,path:folder.local_path,enabled:folder.enabled}));
  if (action === 'get_team_projects') {
    await assertOwner();
    return {action,success:true,projects:[],team_projects:teamProjects,sync_unavailable:syncUnavailable};
  }
  const client = createDesktopPublicApiClient();
  const url = new URL(client.resolveUrl('/users/me/project-preferences', {}));
  url.searchParams.set('teamId', teamId);
  let choice: Choice | undefined;
  if (action === 'select_project') {
    if (typeof args.path !== 'string' || !args.path || args.path.length > 4096 || /[\u0000\r\n]/.test(args.path)) throw Error('Invalid project directory');
    await container.resolve(SystemSettingsService).admitLocalExecution();
    const path = await realpath(args.path);
    if (!(await stat(path)).isDirectory()) throw Error('Project directory unavailable');
    let folder: RuntimeApi.FolderSyncFolderView | undefined;
    for (const candidate of folders) {
      try { if (await realpath(candidate.local_path) === path) {folder=candidate;break;} } catch { /* Unavailable project is never selected by name. */ }
    }
    // Registering a project shares it by default. Keep an existing pause and
    // group identity; selecting an existing replica must never create a new source.
    if (!folder?.account_group_id) {
      if (principal.ownerId !== owner.ownerId) throw Error('Only the computer owner can register a synced project');
      const sync = folderSync(storage), scope = await sync.scope(employeeId,deviceId);
      const configured: RuntimeApi.FolderSyncFolder[] = folders.filter(value=>value.team_id === (teamId || undefined)).map(value => ({
        id:value.id,name:value.name,role:value.role,enabled:value.enabled,excludes:value.excludes,
        ...(value.team_id?{team_id:value.team_id}:{}),...(value.account_group_id?{account_group_id:value.account_group_id}:{}),
        ...(value.role === 'share'?{path:value.path}:{source:value.source}),
      }));
      const id = folder?.id ?? randomUUID(), groupId = randomUUID();
      const next: RuntimeApi.FolderSyncFolder = {id,name:folder?.name ?? (basename(path) || 'Project').slice(0,100),role:folder?.role ?? 'share',enabled:folder?.enabled ?? true,
        excludes:folder?.excludes ?? [],account_group_id:groupId,...(teamId?{team_id:teamId}:{}),
        ...(folder?.role === 'follow'?{source:folder.source}:{path})};
      const index = configured.findIndex(value => value.id === id);
      if (index < 0) configured.push(next); else configured[index] = next;
      if (next.role !== 'share') throw Error('Register this folder on its original source computer first');
      await assertOwner();
      await sync.configure(scope,configured,teamId || undefined);
      const saved = (await sync.list(scope,teamId || undefined)).folders;
      folders = [...folders.filter(value=>value.team_id !== (teamId || undefined)),...saved];
      folder = folders.find(value => value.account_group_id === groupId);
      if (!folder) throw Error('Project sync registration could not be verified');
    }
    choice = {teamId,deviceId,employeeId,path,groupId:folder.account_group_id};
  }
  await assertOwner();
  const response = await fetch(url,{method:choice?'POST':'GET',headers:{...createBearerAuthHeaders(principal.token),...(choice?{'Content-Type':'application/json'}:{})},
    ...(choice?{body:JSON.stringify(choice)}:{}),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error(`Unable to sync project selection (HTTP ${response.status}). Your local choice is retained.`);
  const text = await response.text();
  if (text.length > 120000) throw Error('Invalid project preferences');
  const data = JSON.parse(text) as {projects?:Choice[]};
  if (!Array.isArray(data.projects) || data.projects.length > 20 || data.projects.some(p => !p || p.teamId !== teamId || typeof p.path !== 'string' || !p.path || p.path.length > 4096 || /[\u0000\r\n]/.test(p.path) || !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(p.path) || typeof p.deviceId !== 'string' || typeof p.employeeId !== 'string' || p.groupId !== undefined && typeof p.groupId !== 'string')) throw Error('Invalid project preferences');
  await assertOwner();
  return {action,success:true,...resolveProjectChoices(data.projects,deviceId,employeeId,folders),
    team_projects:folders.filter(folder => folder.account_group_id).map(folder => ({id:folder.id,name:folder.name,path:folder.local_path,enabled:folder.enabled})),
    sync_unavailable:syncUnavailable};
}
