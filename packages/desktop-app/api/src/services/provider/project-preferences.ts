import { DevSwarmReviewError, readDevSwarmReview } from './dev-swarm-review';
import { isWikiPagePath, readProjectWiki } from './project-wiki';
import { readProjectSurface } from './project-surface';
import { dashboardRefreshStatus, explicitDashboardRefresh, listProjectDashboardLinks, refreshProjectDashboard } from './project-dashboard';
import { getReviewFeedbackDraft, recordReviewPublication } from './dev-swarm-publication';
import { inspectDevSwarmCheckout, mergeDevSwarmRange, rebuildDevRuntime, stressTestDevSwarm, syncDevSwarmCheckout } from './dev-swarm-checkout';
import { inspectDevSwarmSetup, setDevSwarmAutomation, setDevSwarmBranches } from './dev-swarm-setup';
import { type CredentialFolder, ensureProjectCredentialFolder, listCredentialFolderFiles } from '../devices/credential-folder-files';
import type {ToolExecutionContext} from '../tool/tool-provider-types';
import { listProjectChats } from '../chat/project-chat-index';
import { listChatIncidents } from '../chat/chat-incidents';
import { startMergeCoordinator } from './dev-swarm-merge-coordinator';
import { stat, lstat, realpath, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import { AglitProjectDrive, projectFolderName } from '../devices/aglit-project-drive.cjs';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { RuntimeApi } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { SystemSettingsService } from '../system-settings-service';
import { folderSync } from '../devices/folder-sync-service';
import { canReadProjectDirectory, needsProjectPairing, projectPairingMessage } from '../devices/project-smb-mounts';
import { currentModelOwner } from './user-model-connections';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { checkTeamEmailAccess } from '../auth/team-email-access';

export async function projectPreferences(storage: FileStorageManager, args: Record<string,any>, context?: ToolExecutionContext) {
  const {action,employee_id:employeeId,team_id:teamId = ''} = args;
  const publicationAction = action === 'record_dev_swarm_publication';
  const feedbackAction = action === 'prepare_dev_swarm_feedback';
  const reviewAction = action === 'review_dev_swarm';
  const wikiAction = action === 'read_project_wiki';
  const refreshDashboard = action === 'refresh_project_dashboard';
  const dashboardAction = action === 'read_project_dashboards' || refreshDashboard;
  const incidentAction = action === 'list_project_incidents';
  // Project page checkout actions: path-based, on this computer's checkout only.
  const setupActions = ['inspect_dev_swarm_setup','set_dev_swarm_branches','set_dev_swarm_automation','list_credential_files','list_project_chats','list_project_incidents','start_merge_coordinator'];
  const checkoutAction = ['inspect_dev_swarm_checkout','sync_dev_swarm_checkout','merge_dev_swarm_range','check_dev_swarm_range','rebuild_dev_runtime','stress_test_dev_swarm',...setupActions].includes(action);
  const isReviewAction = reviewAction || publicationAction || feedbackAction || checkoutAction;
  const byProjectId = (reviewAction || feedbackAction || wikiAction || incidentAction || dashboardAction) && args.project_id !== undefined;
  const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
  if (!isReviewAction && !wikiAction && !dashboardAction && !['get_team_projects','initialize_project','rename_project','remove_project','rebind_project'].includes(action) || dashboardAction && !byProjectId || typeof employeeId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(employeeId) || typeof teamId !== 'string' || teamId.length > 200 || /[\u0000\r\n]/.test(teamId) ||
    Object.keys(args).some(k => !(dashboardAction && k === '__userInitiated') && !['action','employee_id','team_id','team_only','path','name','project_id','commit_sha','pull_request','base_sha','file_path','head_line','comment','client_message_id','page','base_branch','integration_branch','stress_every_hours','since_hours','note','dashboard_id','revision','request_pairing','challenge_id','code','x_aglit_ai_tool_reason','x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image'].includes(k)) ||
    (refreshDashboard ? typeof args.dashboard_id !== 'string' || args.dashboard_id.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(args.dashboard_id) ||
      typeof args.revision !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(args.revision) : args.dashboard_id !== undefined || args.revision !== undefined) ||
    args.team_only !== undefined && (typeof args.team_only !== 'boolean' || action !== 'get_team_projects' || !teamId || args.project_id !== undefined) ||
    !isReviewAction && !wikiAction && !['initialize_project','rename_project','remove_project','rebind_project'].includes(action) && args.path !== undefined ||
    !['initialize_project','rename_project'].includes(action) && args.name !== undefined ||
    args.name !== undefined && (typeof args.name !== 'string' || !args.name.trim() || args.name.length > 100 || /[\u0000-\u001f\u007f]/.test(args.name)) ||
    args.commit_sha !== undefined && (!isReviewAction || !sha(args.commit_sha) && !(reviewAction && !byProjectId && args.commit_sha === 'local')) ||
    (action === 'merge_dev_swarm_range' || action === 'check_dev_swarm_range' ? !sha(args.commit_sha) : ['inspect_dev_swarm_checkout','rebuild_dev_runtime','stress_test_dev_swarm',...setupActions].includes(action) && args.commit_sha !== undefined) ||
    (action === 'set_dev_swarm_branches' ? typeof args.base_branch !== 'string' || typeof args.integration_branch !== 'string' : args.base_branch !== undefined || args.integration_branch !== undefined) ||
    (action === 'set_dev_swarm_automation' ? ![0,6,24].includes(args.stress_every_hours)
      : args.stress_every_hours !== undefined) ||
    checkoutAction && !byProjectId && (typeof args.path !== 'string' || !args.path) ||
    (action === 'start_merge_coordinator' ? args.note !== undefined && (typeof args.note !== 'string' || args.note.length > 2000 || /\u0000/.test(args.note)) : args.note !== undefined) ||
    (action === 'list_project_chats' ? args.since_hours !== undefined && (!Number.isSafeInteger(args.since_hours) || args.since_hours < 1 || args.since_hours > 168) : args.since_hours !== undefined) ||
    (publicationAction || feedbackAction ? !sha(args.commit_sha) || !Number.isSafeInteger(args.pull_request) || args.pull_request < 1 : args.pull_request !== undefined) ||
    (feedbackAction ? !sha(args.base_sha) || typeof args.file_path !== 'string' || !args.file_path || args.file_path.length > 4096 || /[\u0000\r\n]/.test(args.file_path) || !Number.isSafeInteger(args.head_line) || args.head_line < 1 :
      args.base_sha !== undefined || args.file_path !== undefined || args.head_line !== undefined) ||
    (feedbackAction ? args.comment !== undefined && (typeof args.comment !== 'string' || !args.comment.trim() || args.comment.length > 4000 || /\u0000/.test(args.comment)) ||
      args.client_message_id !== undefined && (args.comment === undefined || typeof args.client_message_id !== 'string' || !/^[A-Za-z0-9-]{8,128}$/.test(args.client_message_id))
      : args.comment !== undefined || args.client_message_id !== undefined) ||
    args.project_id !== undefined && !byProjectId && !['remove_project','rebind_project','get_team_projects'].includes(action) ||
    byProjectId && (args.path !== undefined || typeof args.project_id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(args.project_id)) ||
    action === 'rename_project' && args.name === undefined ||
    args.request_pairing !== undefined && (args.request_pairing !== true || action !== 'get_team_projects' ||
      args.project_id === undefined || args.challenge_id !== undefined || args.code !== undefined) ||
    (args.challenge_id !== undefined || args.code !== undefined) && (action !== 'get_team_projects' || args.project_id === undefined ||
      typeof args.challenge_id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(args.challenge_id) ||
      typeof args.code !== 'string' || !/^[0-9]{4,12}$/.test(args.code)) ||
    args.page !== undefined && (!wikiAction || typeof args.page !== 'string' || !isWikiPagePath(args.page))) throw Error('Invalid project preference input');
  const owner = await currentModelOwner(storage);
  const callerEmail = (context?.metadata?.remoteAuth as { userEmail?: unknown } | undefined)?.userEmail;
  const callerId = context?.userId;
  const isOwner = (!callerId || callerId === owner.ownerId) &&
    (callerEmail !== undefined
      ? typeof callerEmail === 'string' && callerEmail.trim().toLowerCase() === owner.email
      : Boolean(callerId) || (!context?.isRemoteSession && !context?.publicApiAccessToken));
  const assertOwner = async () => {const now = await currentModelOwner(storage); if (now.ownerId !== owner.ownerId || now.sessionId !== owner.sessionId) throw Error('Project account changed');};
  // A non-owner reads only its enrolled team's projects, and only while the team still grants this
  // verified account access to this computer: the same live check as member chat start
  // (device-signed /companies/email-access, team action 'authorize'). Removed members, accounts
  // that never accepted, and any failure to answer are refused.
  if (!isOwner && (typeof callerEmail !== 'string' ||
      !await checkTeamEmailAccess(storage, callerEmail.trim().toLowerCase()).catch(() => false)))
    throw Error('Current team access to this computer is required.');
  const deviceId = getLocalSessionDeviceId();
  const employees = container.resolve(EmployeeManagementService);
  let listingEmployee = employeeId;
  let discovery: { teamId: string; peerDevice: string; peerFingerprint: string } | undefined;
  if (!await employees.getAgent(employeeId,{skipProviderHydration:true})) {
    // A chat may ask which synced projects it can delegate to another employee.
    // Never open a project, read a remote path, or act as that employee here.
    if (action !== 'get_team_projects' || args.project_id !== undefined ||
        !isOwner || !context?.sessionId || !context.employeeId || context.employeeTaskDelegation)
      throw Error('Use the employee installed on the authorized project computer.');
    const installed = await employees.getInstalledEmployeeScope(deviceId);
    if (!installed || installed.employeeId !== context.employeeId)
      throw Error('Project discovery requires this computer’s original employee session.');
    const { privateEmployeeRosterFor } = await import('../devices/private-employee-tools');
    const roster = await privateEmployeeRosterFor(storage, context, employeeId);
    const matches = roster.employees.filter(entry => !entry.local && entry.employeeId === employeeId);
    const peer = matches[0];
    if (matches.length !== 1 || !peer?.fingerprint)
      throw Error('Could not verify the destination employee. Check the employee directory and retry.');
    const team = await currentEnrollmentTeam(storage, deviceId, 'required');
    if (!team || (teamId && team.teamId !== teamId) ||
        !team.computers.some(entry => entry.deviceId === peer.deviceId))
      throw Error('Choose an employee on this computer’s enrolled team.');
    discovery = { teamId: team.teamId, peerDevice: peer.deviceId, peerFingerprint: peer.fingerprint };
    listingEmployee = installed.employeeId;
  }
  const teamOnly = args.team_only || !isOwner;
  let listingTeamId = discovery?.teamId || teamId || undefined;
  if (!isOwner && action === 'get_team_projects' && args.project_id === undefined) {
    const team = await currentEnrollmentTeam(storage, deviceId, 'required');
    if (!team || (teamId && team.teamId !== teamId)) throw Error('Select a computer enrolled in this team.');
    listingTeamId = team.teamId;
  }
  // Personal projects are untagged or tagged with the owner's personal team (the Worker's personalTeamId).
  const personalTeam = `personal:${createHash('sha256').update(owner.ownerId).digest('hex')}`;
  if (action === 'get_team_projects' && args.project_id !== undefined) {
    if (typeof args.project_id !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(args.project_id)) throw Error('Registered owner project required');
    // A current team member opens the same team projects its listing shows (synced ones need a
    // mount), on this computer's enrolled team only. Refusing them left every member's New Chat
    // on a blank project picker.
    let memberTeam: string | undefined;
    if (!isOwner) {
      if (args.challenge_id !== undefined || args.request_pairing) throw Error('Only the computer owner can confirm this computer with the project source.');
      const team = await currentEnrollmentTeam(storage, deviceId, 'required').catch(() => null);
      if (!team || teamId && team.teamId !== teamId) throw Error('Select a computer enrolled in this team.');
      memberTeam = team.teamId;
    }
    const sync = folderSync(storage);
    // Opening a saved selection may be automatic. Ask for a code only on
    // the owner's explicit retry, and submit it only to that same source.
    if ((typeof args.challenge_id === 'string') !== (typeof args.code === 'string')) throw Error('Send challenge_id and code together');
    const authentication = typeof args.challenge_id === 'string' && typeof args.code === 'string'
      ? {challenge_id: args.challenge_id, code: args.code} : undefined;
    const foreground = isOwner && Boolean(authentication || args.request_pairing);
    const askOwner = 'Ask the owner of this computer to open the project and confirm it with the source.';
    // Opens took 4–34 s on a Windows computer with no record of which step waited.
    const openStarted = Date.now();
    const {registry, record} = await sync.account.admission(args.project_id, {
      foreground, authentication,
      checkRecord: candidate => {
        // As in the listing, a member may omit team_id. The verified enrollment sets the scope.
        const folderTeam = candidate.folder.team_id;
        const teamMatches = isOwner
          ? !folderTeam || folderTeam === teamId || folderTeam === personalTeam
          : !!memberTeam && folderTeam === memberTeam;
        if (candidate.scope.ownerId !== owner.ownerId || candidate.scope.employeeId !== employeeId || !teamMatches)
          throw Error('Project is outside the selected employee or team');
      },
    }).catch((error: unknown) => {
      if (!needsProjectPairing(error)) throw error;
      if (!foreground) throw Error(isOwner ? projectPairingMessage : askOwner);
      const challengeId = (error as {challengeId?: unknown}).challengeId;
      throw Error(typeof challengeId === 'string'
        ? `The project source must confirm this computer. Read the code with "aglit access codes" on the source computer, then open the project again with challenge_id ${challengeId} and that code.`
        : 'The project source must confirm this computer. Open the project again to request a security code.');
    });
    const sourceCheckMs = Date.now() - openStarted;
    // Zero trust: confirm the member's current team access right before the mount opens.
    if (memberTeam && !await checkTeamEmailAccess(storage, String(callerEmail).trim().toLowerCase()).catch(() => false))
      throw Error('Current team access to this computer is required.');
    let selected: string;
    if (record.folder.role === 'share') {
      // The original computer already owns this directory. Only followers mount it.
      const project = registry.groups.find(group => group.id === args.project_id && group.enabled && !group.deleted);
      if (!project || project.source.device_id !== deviceId || project.source.employee_id !== employeeId ||
          project.source.folder_id !== record.folder.id || project.team_id !== record.folder.team_id)
        throw Error('The registered project source changed. Reopen the project.');
      const directory = await sync.engine.appliedProjectPath(record).then(async registered => {
        if (!registered || !isAbsolute(registered)) return null;
        // The registry stores the resolved source, not the visible Drive alias.
        // Do not follow a replacement link after the layout has been cached.
        const canonical = await realpath(registered);
        if (canonical !== registered) throw Error('The registered project source changed. Reopen the project.');
        return canonical;
      }).catch((error: NodeJS.ErrnoException) => {
        if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code ?? '')) return null;
        throw error;
      });
      if (!directory || !await canReadProjectDirectory(directory))
        throw Error('The original project folder is missing or unreadable. Check it on the source computer.');
      selected = directory;
    } else {
      // Restoring a remembered selection also uses this action. Keep automatic
      // retries subject to the per-share backoff and confirmation checks.
      // Only a successful response from the exact source clears its pairing
      // refusal. The code was consumed by the catalog, never replay it on SMB.
      if (foreground) sync.mounts.sourceConfirmed(record);
      selected = await sync.mounts.open(record).catch((error: unknown) => {
        console.warn(`[Project Sync] Open of ${args.project_id} for ${employeeId} failed after ${Date.now() - openStarted}ms (source check ${sourceCheckMs}ms): ${error instanceof Error ? error.message : String(error)}`);
        if (!isOwner && sync.mounts.status(record).failure?.requiresPairing)
          throw Error(askOwner);
        throw error;
      });
    }
    const openMs = Date.now() - openStarted;
    if (openMs >= 5000) console.warn(`[Project Sync] Slow open of ${args.project_id} for ${employeeId} (${record.folder.role}): ${openMs}ms, source check ${sourceCheckMs}ms`);
    if (memberTeam && !await checkTeamEmailAccess(storage, String(callerEmail).trim().toLowerCase()).catch(() => false))
      throw Error('Current team access to this computer is required.');
    await assertOwner();
    const read = await readProjectSurface(selected);
    // Surface lookup can outlive a Windows mapping. Never advertise a retired UNC.
    if (process.platform === 'win32' && record.folder.role === 'follow' &&
        sync.mounts.status(record).directory !== selected) {
      throw Error('Project share reconnected during open. Reopen the registered project.');
    }
    // A localhost page runs on the source computer, not on one that only mounts its files.
    const surface = read?.local && record.folder.role !== 'share' ? null : read;
    return {action, success:true, selected, project_id:args.project_id, project_name:record.folder.name, projects:[selected],
      ...(surface ? {project_surface:surface} : {})};
  }
  if (incidentAction && byProjectId) {
    if (!isOwner) throw Error('Only the computer owner can read project incidents.');
    const { registry, record } = await folderSync(storage).account.admission(args.project_id);
    const project = registry.groups.find(group => group.id === args.project_id && group.enabled && !group.deleted);
    if (!project || project.source.device_id !== deviceId || project.source.employee_id !== employeeId ||
        record.scope.ownerId !== owner.ownerId || record.scope.employeeId !== employeeId ||
        record.folder.role !== 'share' || record.folder.id !== project.source.folder_id ||
        record.folder.team_id !== project.team_id || teamId && project.team_id !== teamId) {
      throw Error('Use the original project computer to read incidents.');
    }
    const incidents = await listChatIncidents(storage, owner, project.id, project.team_id);
    await assertOwner();
    return { action, success: true, incidents };
  }
  if (dashboardAction) {
    if (!isOwner) throw Error('Only the computer owner can read these project dashboards.');
    if (refreshDashboard && !(context as (ToolExecutionContext & { [explicitDashboardRefresh]?: boolean }) | undefined)?.[explicitDashboardRefresh]) {
      throw Error('Start dashboard refresh from the Projects Dashboard.');
    }
    const projectId = args.project_id as string;
    const readSource = async () => {
      const { registry, record } = await folderSync(storage).account.admission(projectId);
      const project = registry.groups.find(group => group.id === projectId && group.enabled && !group.deleted);
      if (!project || project.source.device_id !== deviceId || project.source.employee_id !== employeeId ||
        record.scope.ownerId !== owner.ownerId || record.scope.deviceId !== deviceId || record.scope.employeeId !== employeeId ||
        record.folder.role !== 'share' || record.folder.id !== project.source.folder_id ||
        record.folder.team_id !== project.team_id ||
        (project.team_id && project.team_id !== personalTeam && project.team_id !== teamId)) {
        throw Error('Use the original project computer and team to open this Dashboard.');
      }
      await assertOwner();
      if (typeof record.folder.path !== 'string' || !isAbsolute(record.folder.path)) {
        throw Error('The registered dashboard source directory is unavailable.');
      }
      return { id: record.folder.id, team_id: record.folder.team_id, path: record.folder.path };
    };
    const folder = await readSource();
    const assertProjectSource = async () => {
      const current = await readSource();
      if (current.id !== folder.id || current.path !== folder.path || current.team_id !== folder.team_id) {
        throw Error('The registered project source changed. Reopen the Dashboard.');
      }
    };
    const scope = { ownerId: owner.ownerId, projectId, sourceFolderId: folder.id };
    if (refreshDashboard) {
      await container.resolve(SystemSettingsService).admitLocalExecution();
      const { runDashboardRefreshModel } = await import('./project-dashboard-model');
      const refresh = await refreshProjectDashboard(scope, folder.path, args.dashboard_id, args.revision, assertProjectSource,
        request => runDashboardRefreshModel(storage, owner.email, request, assertProjectSource));
      return { action, success: true, refresh };
    }
    const result = await listProjectDashboardLinks(folder.path);
    await assertProjectSource();
    return { action, success: true, ...result,
      dashboards: result.dashboards.map(dashboard => ({ ...dashboard, refresh: dashboardRefreshStatus(scope, dashboard.id) })) };
  }
  let folders: RuntimeApi.FolderSyncFolderView[] = [];
  let syncUnavailable = false;
  // Owner-local reason behind sync_unavailable. Pickers and the CLI only had the
  // boolean, so a failing account reconcile was undiagnosable (Miki, 2026-11-29).
  let syncError: string | undefined;
  {
    const sync = folderSync(storage);
    const scope = await sync.scope(listingEmployee,deviceId);
    const settings = await sync.list(scope, listingTeamId);
    const listings = teamOnly ? [settings] : [
      ...(listingTeamId ? [await sync.list(scope)] : []),
      ...(teamId === personalTeam ? [] : [await sync.list(scope, personalTeam)]),
      settings];
    const listed = listings.flatMap(list => list.folders);
    // Projects hosted on this computer lead, so review defaults and pickers start with local checkouts.
    folders = listed.filter((folder,index)=>listed.findIndex(value=>value.id===folder.id)===index)
      .sort((a,b)=>Number(b.role==='share')-Number(a.role==='share'));
    syncError = listings.find(list => list.account_error)?.account_error?.slice(0, 300);
    syncUnavailable = Boolean(syncError);
  }
  // Pickers hide credential bundles, throwaway temp-dir projects and duplicate aliases of one
  // directory. They stay registered, synced and addressable by every other action.
  const hiddenGroups = new Set<string>();
  {
    const seenSources = new Set<string>();
    for (const folder of folders) {
      if (!folder.account_group_id) continue;
      // Only local checkouts are read; a stale project mount must never block the picker.
      const local = folder.role === 'share';
      const source = local ? await realpath(folder.local_path).catch(() => undefined) : folder.local_path;
      // A local source that no longer resolves (archived, deleted, broken temp alias) is not pickable.
      if (!source) { hiddenGroups.add(folder.account_group_id); continue; }
      // picker_hidden already carries the shared name rule (isHiddenProjectName) for followed projects.
      if (folder.picker_hidden || local && (/^(?:\/private)?\/(?:tmp|var\/folders)\//.test(source) || seenSources.has(source))) hiddenGroups.add(folder.account_group_id);
      else if (local) seenSources.add(source);
    }
  }
  const pickerFolders = (list: RuntimeApi.FolderSyncFolderView[]) => list.filter(folder => folder.account_group_id && !hiddenGroups.has(folder.account_group_id));
  const teamProjects = pickerFolders(folders).map(folder => {
    const source = folder.role === 'share' ? folder.connection : folder.source;
    const ownerSource = isOwner ? source : undefined;
    return {
      id:folder.account_group_id!, name:folder.name, path:folder.local_path, enabled:folder.enabled,
      sync_status: !folder.enabled ? 'paused' : folder.status,
      ...(ownerSource ? {source_device_id:ownerSource.device_id, source_employee_id:ownerSource.employee_id}
        : args.team_only ? {source_device_id:folder.role === 'share' ? deviceId : folder.source?.device_id} : {}),
      ...(['darwin','win32'].includes(process.platform) && folder.role === 'follow' ? {requires_mount:true} : {}),
    };
  });
  if(action==='rebind_project'){
    if(!isOwner)throw Error('Only the computer owner can adopt a project source');
    if(typeof args.project_id!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(args.project_id)||typeof args.path!=='string'||!isAbsolute(args.path)||args.path.length>4096||/[\u0000\r\n]/.test(args.path))throw Error('An exact registered project and canonical target directory are required');
    await container.resolve(SystemSettingsService).admitLocalExecution();
    const target=await realpath(args.path);
    const sync=folderSync(storage),scope=await sync.scope(employeeId,deviceId);
    await assertOwner();
    const adopted=await sync.account.rebind(scope,args.project_id,target,teamId||undefined);
    await assertOwner();
    const listed=await sync.list(scope,teamId||undefined);
    const folder=listed.folders.find(value=>value.account_group_id===args.project_id&&value.local_path===adopted.source);
    if(!folder)throw Error('Adopted project readback unavailable; preserve the source and recovery copy');
    return {action,success:true,project_id:args.project_id,project_name:folder.name,sync_enabled:folder.enabled,
      selected:folder.local_path,projects:listed.folders.filter(value=>value.enabled).map(value=>value.local_path),
      team_projects:pickerFolders(listed.folders).map(value=>({id:value.account_group_id!,name:value.name,path:value.local_path,enabled:value.enabled})),
      recovery_path:adopted.recovery,sync_unavailable:!!listed.account_error};
  }
  if (isReviewAction) {
    // Current team members read the Review tab (review list, guide, files, proof links) and send line
    // comments, for projects tagged with this computer's enrolled team. Never the owner's uncommitted
    // working tree. Merge, publication, setup, credentials and checkout actions stay owner-only.
    let memberTeam: string | undefined;
    if (!isOwner) {
      if (!reviewAction && !(feedbackAction && args.comment !== undefined) || args.commit_sha === 'local') throw Error('Only the computer owner can review this project.');
      const team = await currentEnrollmentTeam(storage, deviceId, 'required').catch(() => null);
      if (!team || team.teamId !== teamId) throw Error('Only the computer owner can review this project.');
      memberTeam = team.teamId;
    }
    // Members are re-checked live after each read, so a removal mid-request returns nothing.
    const assertAccess = async () => {
      await assertOwner();
      if (memberTeam && !await checkTeamEmailAccess(storage, String(callerEmail).trim().toLowerCase()).catch(() => false))
        throw Error('Current team access to this computer is required.');
    };
    const matches = folders.filter(candidate => candidate.account_group_id && candidate.enabled && (byProjectId
      ? candidate.account_group_id === args.project_id && candidate.role === 'share' && candidate.enabled
      : candidate.local_path === args.path));
    const folder = matches.find(candidate => candidate.team_id === (teamId || undefined)) ??
      (teamId ? matches.find(candidate => !candidate.team_id) : undefined) ??
      (teamId !== personalTeam ? matches.find(candidate => candidate.team_id === personalTeam) : undefined);
    if (!folder?.account_group_id || memberTeam && folder.team_id !== memberTeam) throw Error('Choose a registered project in this team.');
    await assertOwner();
    if (byProjectId) {
      const { registry, record } = await folderSync(storage).account.admission(folder.account_group_id);
      const group = registry.groups.find(value => value.id === folder.account_group_id);
      const source = group?.source;
      if (!source || source.device_id !== deviceId || source.folder_id !== folder.id || source.employee_id !== record.scope.employeeId ||
          memberTeam && group.team_id !== memberTeam) {
        throw Error('The registered project source changed. Refresh the review.');
      }
      await assertOwner();
    }
    const scope = { ownerId: owner.ownerId, deviceId, projectId: folder.account_group_id };
    if (checkoutAction) {
      const projectPath = folder.local_path;
      try {
        if (action === 'inspect_dev_swarm_checkout') {
          const checkout_status = await inspectDevSwarmCheckout(projectPath);
          await assertOwner();
          return { action, success: true, projects: [], checkout_status };
        }
        if (action === 'sync_dev_swarm_checkout') {
          await assertOwner();
          const checkout_sync = await syncDevSwarmCheckout(projectPath, args.commit_sha);
          return { action, success: true, projects: [], checkout_sync };
        }
        if (action === 'merge_dev_swarm_range' || action === 'check_dev_swarm_range') {
          await assertOwner();
          const range_merge = await mergeDevSwarmRange(projectPath, args.commit_sha, { push: action === 'merge_dev_swarm_range' });
          return { action, success: true, projects: [], range_merge };
        }
        if (action === 'inspect_dev_swarm_setup') {
          const swarm_setup = await inspectDevSwarmSetup(projectPath);
          await assertOwner();
          return { action, success: true, projects: [], swarm_setup };
        }
        if (action === 'set_dev_swarm_branches') {
          await assertOwner();
          return { action, success: true, projects: [], swarm_setup: { branch_update: await setDevSwarmBranches(projectPath, args.base_branch, args.integration_branch) } };
        }
        if (action === 'set_dev_swarm_automation') {
          await assertOwner();
          return { action, success: true, projects: [], swarm_setup: { automation: await setDevSwarmAutomation(projectPath, args.stress_every_hours) } };
        }
        if (action === 'list_project_incidents') {
          const incidents = await listChatIncidents(storage, owner, folder.account_group_id, folder.team_id);
          await assertOwner();
          return { action, success: true, incidents };
        }
        if (action === 'list_project_chats') {
          // Chats on this computer working in this project: the merge coordinator's roster.
          const since_hours = args.since_hours ?? 24;
          const chats = await listProjectChats(storage, folder.account_group_id, {
            sinceMs: Date.now() - since_hours * 3_600_000,
            currentSessionId: (context as {sessionId?: string} | undefined)?.sessionId,
          });
          await assertOwner();
          return { action, success: true, projects: [], project_chats: { project_id: folder.account_group_id, since_hours, chats } };
        }
        if (action === 'start_merge_coordinator') {
          await assertOwner();
          const coordinator = await startMergeCoordinator(storage, projectPath,
            { project_id: folder.account_group_id, ...(folder.team_id ? { team_id: folder.team_id } : {}) }, args.note?.trim() || undefined);
          return { action, success: true, projects: [], merge_coordinator: coordinator };
        }
        if (action === 'list_credential_files') {
          const credentialFolders: CredentialFolder[] = [];
          if (folder.role === 'share') {
            const local_path = await ensureProjectCredentialFolder(storage.userDataPath, folder.account_group_id);
            credentialFolders.push({ name: 'Project Credentials', local_path, role: folder.role, enabled: folder.enabled });
          }
          await assertOwner();
          const credential_files = await listCredentialFolderFiles(credentialFolders);
          await assertOwner();
          return { action, success: true, projects: [], credential_files };
        }
        if (action === 'stress_test_dev_swarm') {
          await assertOwner();
          return { action, success: true, projects: [], dev_stress: await stressTestDevSwarm(projectPath) };
        }
        await assertOwner();
        return { action, success: true, projects: [], dev_rebuild: await rebuildDevRuntime(projectPath) };
      } catch (error) {
        if (error instanceof DevSwarmReviewError) throw error;
        throw Error(error instanceof Error && error.message.length < 400 ? error.message : 'The project checkout action failed. Try again.');
      }
    }
    if (publicationAction) {
      const { getNativeToolCaller } = await import('./codex-runtime-tools');
      const native = getNativeToolCaller();
      const trustedCaller = native
        ? native.employeeId === employeeId && native.sessionId === context?.sessionId
        : context?.source === 'mcp_stdio';
      if (!trustedCaller || !context || context.isRemoteSession || context.persistExecution === false ||
        context.employeeId !== employeeId || !context.sessionId) throw Error('Record publication from the chat that submitted the PR.');
      const { resolveNativeChatPresentationScope } = await import('./codex-session-history');
      const chat = await resolveNativeChatPresentationScope(storage, employeeId, context.sessionId);
      const codexThreadId = chat.legacySessionId === context.sessionId ? chat.sessionId : undefined;
      await recordReviewPublication(storage, scope, folder.local_path, args.pull_request, args.commit_sha,
        { employeeId, sessionId: context.sessionId, codexThreadId }, assertOwner);
      return { action, success: true, projects: [] };
    }
    if (feedbackAction) {
      const review_feedback = await getReviewFeedbackDraft(storage, scope, folder.local_path,
        { pullRequest: args.pull_request, base: args.base_sha, head: args.commit_sha },
        { path: args.file_path, side: 'head', line: args.head_line });
      await assertAccess();
      if (args.comment === undefined || !review_feedback) return { action, success: true, projects: [], ...(review_feedback ? { review_feedback } : {}) };
      // Delivered here, not by the browser: a member cannot address the owner's chat directly. The
      // authenticated caller is the sender, so the chat shows who wrote the comment.
      const clientMessageId = typeof args.client_message_id === 'string' ? args.client_message_id : randomUUID();
      const [{ ToolsProviderService }] = await Promise.all([import('../tool/tools-provider-service')]);
      const delivery = await container.resolve(ToolsProviderService).executeTool('p1_chat', {
        action: 'queue_message', employee_id: review_feedback.employee_id, session_id: review_feedback.session_id,
        resume_inactive_session: true, focus: false, client_message_id: clientMessageId,
        message: `${review_feedback.context}\n\nReviewer feedback:\n${String(args.comment).trim()}`,
      }, { id: clientMessageId, employeeId: review_feedback.employee_id, sessionId: review_feedback.session_id,
        metadata: { userInitiated: true, ...(typeof callerEmail === 'string' ? { remoteAuth: { userEmail: callerEmail.trim().toLowerCase() } } : {}) } });
      const meta = delivery._meta ?? {};
      if (delivery.isError || meta.sessionId !== undefined && meta.sessionId !== review_feedback.session_id)
        throw Error('The publishing chat did not accept the review comment.');
      return { action, success: true, projects: [], review_feedback: { ...review_feedback, delivered: true } };
    }
    try {
      const swarm_review = await readDevSwarmReview(folder.local_path, args.commit_sha, !byProjectId && !memberTeam);
      await assertAccess();
      return { action, success: true, projects: [], swarm_review };
    } catch (error) {
      if (!(error instanceof DevSwarmReviewError)) throw Error('Could not load dev swarm changes. Try again.');
      if (args.commit_sha === 'local' || byProjectId || folder.role !== 'follow' || !folder.enabled) throw error;
      const { registry } = await folderSync(storage).account.admission(folder.account_group_id);
      const group = registry.groups.find(value => value.id === folder.account_group_id);
      const source = group?.source;
      if (!group || !source || source.device_id === deviceId || !registry.devices.some(device =>
        device.device_id === source.device_id && device.identity_fingerprint === source.identity_fingerprint) ||
        group.team_id && !registry.teams.some(team => team.team_id === group.team_id && team.device_ids.includes(source.device_id))) throw error;
      await assertAccess();
      return { action, success: true, projects: [], review_source: {
        project_id: folder.account_group_id, device_id: source.device_id, employee_id: source.employee_id,
      } };
    }
  }
  if (wikiAction) {
    if (!isOwner) throw Error('Only the computer owner can read this project wiki.');
    const matches = folders.filter(candidate => candidate.account_group_id && candidate.enabled && (byProjectId
      ? candidate.account_group_id === args.project_id && candidate.role === 'share' && candidate.enabled
      : candidate.local_path === args.path));
    const folder = matches.find(candidate => candidate.team_id === (teamId || undefined)) ??
      (teamId ? matches.find(candidate => !candidate.team_id) : undefined) ??
      (teamId !== personalTeam ? matches.find(candidate => candidate.team_id === personalTeam) : undefined);
    if (!folder?.account_group_id) throw Error('Choose a registered project in this team.');
    await assertOwner();
    if (byProjectId) {
      const { registry, record } = await folderSync(storage).account.admission(folder.account_group_id);
      const source = registry.groups.find(group => group.id === folder.account_group_id)?.source;
      if (!source || source.device_id !== deviceId || source.folder_id !== folder.id || source.employee_id !== record.scope.employeeId) {
        throw Error('The registered project source changed. Refresh the wiki.');
      }
      await assertOwner();
    }
    const project_wiki = await readProjectWiki(folder.local_path, typeof args.page === 'string' ? args.page : undefined);
    await assertOwner();
    return { action, success: true, projects: [], project_wiki };
  }
  if (action === 'get_team_projects') {
    if (discovery) {
      // Intersect the existing picker (including hidden-folder filtering) with
      // the current same-owner team registry. This is not evidence of a mount.
      const {teamId: sharedTeam, peerDevice, peerFingerprint} = discovery;
      const registry = await folderSync(storage).account.snapshot(true);
      const shared = registry.teams.some(team => team.team_id === sharedTeam &&
        team.device_ids.includes(deviceId) && team.device_ids.includes(peerDevice));
      if (!shared || !registry.devices.some(peer => peer.device_id === peerDevice &&
          peer.owned && peer.identity_fingerprint === peerFingerprint))
        throw Error('The destination computer is not in this account and team.');
      const visible = new Set(registry.groups.filter(group => !group.deleted && group.enabled &&
        (group.team_id === sharedTeam || (!args.team_only && !teamId &&
          (!group.team_id || group.team_id === personalTeam) &&
          registry.devices.some(source => source.owned && source.device_id === group.source.device_id))))
        .map(group => group.id));
      const projects = teamProjects.filter(project => project.enabled && visible.has(project.id))
        .map(({id, name, enabled}) => ({id, name, enabled}));
      await assertOwner();
      return {action, success:true, projects:[], shared_projects:projects, sync_unavailable:syncUnavailable,
        mount_verified:false};
    }
    // Only local checkouts are read here. A mounted project returns its page when it is opened.
    const localPaths = new Set(folders.filter(folder => folder.role === 'share').map(folder => folder.local_path));
    const listedProjects = await Promise.all(teamProjects.map(async project => {
      const surface = project.enabled && localPaths.has(project.path) ? await readProjectSurface(project.path) : null;
      return surface ? {...project, surface} : project;
    }));
    await assertOwner();
    return {action,success:true,projects:[],team_projects:listedProjects,sync_unavailable:syncUnavailable,
      ...(isOwner && syncUnavailable && syncError ? {sync_error:syncError} : {})};
  }
  if(action==='remove_project'){
    if(!isOwner)throw Error('Only the computer owner can remove synced projects');
    await container.resolve(SystemSettingsService).admitLocalExecution();
    if(args.project_id!==undefined&&(typeof args.project_id!=='string'||!(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(args.project_id))))throw Error('Registered project ID required');
    let groupId=args.project_id as string|undefined;
    if(args.path!==undefined){
      if(typeof args.path!=='string'||!isAbsolute(args.path)||args.path.length>4096||/[\u0000\r\n]/.test(args.path))throw Error('Invalid project directory');
      const path=await realpath(args.path);const matching=[];
      for(const folder of folders.filter(value=>value.account_group_id&&value.team_id===(teamId||undefined))){try{if(await realpath(folder.local_path)===path)matching.push(folder);}catch{}}
      const groups=[...new Set(matching.map(folder=>folder.account_group_id!))];
      if(groups.length!==1||groupId&&groupId!==groups[0])throw Error('Choose an exact registered project in this team');
      groupId=groups[0];
    }
    if(!groupId)throw Error('Choose a registered project to remove');
    await assertOwner();const sync=folderSync(storage),scope=await sync.scope(employeeId,deviceId);
    const removed=await sync.account.removeProject(scope,groupId,teamId||undefined);await assertOwner();
    const listed:RuntimeApi.FolderSyncSettings=await sync.list(scope,teamId||undefined);await assertOwner();
    const remaining=listed.folders.filter(folder=>folder.account_group_id!==groupId);
    return {action,success:true,project_id:removed.id,project_name:removed.name,sync_enabled:false,
      selected:remaining.find(folder=>folder.enabled)?.local_path??null,projects:remaining.filter(folder=>folder.enabled).map(folder=>folder.local_path),
      team_projects:pickerFolders(remaining).map(folder=>({id:folder.account_group_id!,name:folder.name,path:folder.local_path,enabled:folder.enabled})),sync_unavailable:!!listed.account_error};
  }
  // Only initialization and renaming remain: both register the project with account sync.
  await container.resolve(SystemSettingsService).admitLocalExecution();
  if (!isOwner) throw Error('Only the computer owner can manage synced projects');
  if (action === 'initialize_project' && args.path === undefined) {
    if (typeof args.name !== 'string' || !args.name.trim()) throw Error('A project name or absolute directory is required');
    const name = projectFolderName(args.name);
    if (name !== args.name.normalize('NFC').trim()) throw Error('Use a portable project folder name');
    const root = new AglitProjectDrive().root;
    await assertOwner();
    await mkdir(root, {recursive:true,mode:0o700});
    const original = await lstat(root);
    if (!original.isDirectory() || original.isSymbolicLink() || await realpath(root) !== resolve(root) ||
        process.getuid && original.uid !== process.getuid()) throw Error('Original project drive required');
    args = {...args,path:join(root,name)};
  }
  if (typeof args.path !== 'string' || !args.path || !isAbsolute(args.path) || args.path.length > 4096 || /[\u0000\r\n]/.test(args.path)) throw Error('Invalid project directory');
  if (action === 'initialize_project') {
    await assertOwner();
    await mkdir(args.path,{recursive:true});
  }
  const path = await realpath(args.path);
  if (!(await stat(path)).isDirectory()) throw Error('Project directory unavailable');
  let folder: RuntimeApi.FolderSyncFolderView | undefined;
  const sync = folderSync(storage);
  const mountedRecords = (await sync.engine.records()).filter(record =>
    record.scope.ownerId === owner.ownerId && record.scope.employeeId === employeeId && sync.mounts.supports(record));
  for (const candidate of folders) {
    const record = mountedRecords.find(item => item.folder.id === candidate.id);
    const mounted = record && sync.mounts.status(record).directory;
    try { if ((mounted && await realpath(mounted) === path) || await realpath(candidate.local_path) === path) {folder=candidate;break;} } catch { /* Unavailable project is never matched by name. */ }
  }
  if (action === 'rename_project' && !folder?.account_group_id) throw Error('Initialize this project before renaming it');
  const scope = await sync.scope(employeeId,deviceId);
  const projectTeam = folder ? folder.team_id : teamId || undefined;
  await assertOwner();
  const saved = await sync.account.project(scope,{path,...(args.name?{name:args.name.trim()}:{}),
    initialize:action==='initialize_project',rename:action==='rename_project'},projectTeam);
  const listed = (await sync.list(scope,projectTeam)).folders;
  folders = [...folders.filter(value=>value.team_id!==projectTeam),...listed];
  folder = folders.find(value=>value.account_group_id===saved.account_group_id);
  if (!folder) throw Error('Project registration could not be verified');
  await assertOwner();
  return {action,success:true,project_id:folder.account_group_id,project_name:folder.name,sync_enabled:folder.enabled,
    selected:folder.local_path,projects:[...new Set([folder.local_path,...folders.filter(value=>value.enabled&&value.account_group_id).map(value=>value.local_path)])],
    team_projects:pickerFolders(folders).map(value=>({id:value.account_group_id!,name:value.name,path:value.local_path,enabled:value.enabled})),sync_unavailable:syncUnavailable};
}
