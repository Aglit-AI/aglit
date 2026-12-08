import { createDesktopPublicApiClient } from '../../../lib/publicApiClient';
import { useWebChatDockStore } from '../../../stores/webChatDockStore';
import type { PendingRemoteNewChatLaunch } from '../../../stores/remoteNewChatLaunchStore';
import type { getRuntimeAPI } from '../../../api/runtime-api';

export type ProjectPreference = {
  employeeProjectId: string | null; overallProjectId: string | null;
  employeeProjectName?: string | null; overallProjectName?: string | null;
};
const route = '/users/me/new-chat-project/:employeeId';
const preferenceKey = (account: string, employeeId?: string) =>
  `aglit:acknowledged-new-chat-project:${JSON.stringify([account, employeeId])}`;
const nameKey = (account: string, projectId: string) =>
  `aglit:new-chat-project-name:${JSON.stringify([account, projectId])}`;
const readLocal = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const active = (account: string) => useWebChatDockStore.getState().accountScopeKey === account;
const pending = new Map<string, Promise<void>>();
export const newChatProjectSavedEvent = 'aglit-acknowledged-new-chat-project';

export async function readNewChatProjectPreference(account: string, employeeId: string): Promise<ProjectPreference | null> {
  await pending.get(account);
  if (!active(account)) return null;
  // This browser's copy answers while the account store is unreachable or still empty
  // (a pick made before a failed save is still the user's choice).
  const local = (): ProjectPreference => {
    const employeeProjectId = readLocal(preferenceKey(account, employeeId)), overallProjectId = readLocal(preferenceKey(account));
    return {
      employeeProjectId, overallProjectId,
      employeeProjectName: employeeProjectId ? readLocal(nameKey(account, employeeProjectId)) : null,
      overallProjectName: overallProjectId ? readLocal(nameKey(account, overallProjectId)) : null,
    };
  };
  try {
    const preference: ProjectPreference = await createDesktopPublicApiClient().invoke(route, { employeeId }, { signal: AbortSignal.timeout(4000) });
    if (!active(account)) return null;
    const fallback = local();
    return {
      employeeProjectId: preference.employeeProjectId ?? fallback.employeeProjectId,
      overallProjectId: preference.overallProjectId ?? fallback.overallProjectId,
      employeeProjectName: preference.employeeProjectName ?? (preference.employeeProjectId ? readLocal(nameKey(account, preference.employeeProjectId)) : fallback.employeeProjectName),
      overallProjectName: preference.overallProjectName ?? (preference.overallProjectId ? readLocal(nameKey(account, preference.overallProjectId)) : fallback.overallProjectName),
    };
  } catch {
    return active(account) ? local() : null;
  }
}

/** Remembers the project the user picked (or started a chat in) for this employee and overall,
 * in this browser at once and in the account so every device and browser restores it. */
export function saveNewChatProjectChoice(account: string | null | undefined, employeeId: string | null | undefined,
  projectId: string | null | undefined, projectName?: string): void {
  if (!account || !employeeId || !projectId || !active(account)) return;
  const name = projectName?.trim().slice(0, 100) || undefined;
  try {
    localStorage.setItem(preferenceKey(account, employeeId), projectId);
    localStorage.setItem(preferenceKey(account), projectId);
    if (name) localStorage.setItem(nameKey(account, projectId), name);
  } catch { /* The account store is authoritative without browser storage. */ }
  const write = (pending.get(account) ?? Promise.resolve()).then(async () => {
    if (!active(account)) return;
    for (const delay of [0, 2000, 8000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (!active(account)) return;
      try {
        await createDesktopPublicApiClient().invoke('/users/me/new-chat-project/:employeeId/use',
          { employeeId, projectId, ...(name ? { projectName: name } : {}) }, { signal: AbortSignal.timeout(4000) });
        return;
      } catch (error) {
        const status = (error as { status?: number } | null)?.status;
        if (status === 400 || status === 401 || status === 403) { console.warn('[NewChat] Could not save the selected project', error); return; }
        if (delay === 8000) console.warn('[NewChat] Could not save the selected project', error);
      }
    }
  });
  pending.set(account, write);
  void write.finally(() => { if (pending.get(account) === write) pending.delete(account); });
}

/** A chat started in a project makes it the remembered project at once. Waiting for the first
 * message to show up in the chat's history failed on shared computers, whose history the
 * viewer may not read, so nothing was ever remembered there. */
export async function confirmNewChatProjectUse(
  launch: PendingRemoteNewChatLaunch,
  _runtime?: Pick<ReturnType<typeof getRuntimeAPI>, 'getChat'>,
  _sessionId = launch.sessionId
): Promise<void> {
  saveNewChatProjectChoice(launch.accountScopeKey, launch.employeeId, launch.projectId);
}
