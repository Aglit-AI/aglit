// "Merge features": one coordinator chat asks every chat working in the project to
// reach a mergeable state, reports for review, and tells them when to continue.
// Shared by the project page Review tab and the Notifications Deploys tab.
// Backend: services/provider/dev-swarm-merge-coordinator.ts (p1_system start_merge_coordinator).
import { p1_systemTools } from '../../../generated/tool-client';
import { navigateToRemoteScopedChatSession } from '../../../utils/remoteScopedNavigation';

export type MergeCoordinator = { task_id: string; session_id: string };
/** The project computer runs an Aglit without the coordinator action. */
export class MergeCoordinatorUnsupported extends Error {}

export async function startMergeCoordinator({ employeeId, deviceId, teamId, path, note }: {
  employeeId: string; deviceId?: string; teamId?: string; path: string; note?: string;
}): Promise<MergeCoordinator> {
  const reply = await p1_systemTools.system({ action: 'start_merge_coordinator', employee_id: employeeId, path,
    ...(teamId ? { team_id: teamId } : {}), ...(note?.trim() ? { note: note.trim() } : {}) } as unknown as Parameters<typeof p1_systemTools.system>[0],
  'Start merge coordinator chat', { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false });
  if (!reply.success) {
    const message = reply.error ? String(reply.error) : '';
    if (/Invalid arguments for p1_system action/.test(message)) throw new MergeCoordinatorUnsupported('Update Aglit on the project computer to merge features from here.');
    throw Error(message ? message.replace(/^.*?Error:\s*/, '').slice(0, 400) : 'The project computer did not answer.');
  }
  const coordinator = (reply.data as { merge_coordinator?: MergeCoordinator } | undefined)?.merge_coordinator;
  if (!coordinator?.session_id) throw Error('The project computer did not start the merge chat.');
  // The chat dock is not rendered on /projects, so open the chat itself there.
  navigateToRemoteScopedChatSession(coordinator.session_id, { mode: 'text', employeeId, deviceId: deviceId ?? null,
    fullScreen: typeof window !== 'undefined' && /^\/projects\/*$/.test(window.location.pathname) });
  return coordinator;
}
