import { getAppBaseUrl } from '../../config/remote-config';
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import { UserOAuthRouter } from '../../routers/user-oauth-router';
import { currentApplicationAuthorization } from '../user/account-server-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { requireConfiguredTeamId } from '../remote/configured-team';

export type TeamTaskIdResult = { prefix: string; nextNumber: number; revision: number; canManage: boolean; ticketId?: string; ticketNumber?: number };
export type TaskIdOperation = { action: 'read' } | { action: 'write'; prefix: string; expectedRevision: number } | { action: 'reserve'; taskId: string };

/** The current enrolled team and account own one server-side, idempotent sequence. */
export async function teamTaskIds(storage: FileStorageManager, teamId: string, operation: TaskIdOperation): Promise<TeamTaskIdResult> {
  if (await requireConfiguredTeamId(storage) !== teamId) throw Error('Current enrolled team required');
  const application = await currentApplicationAuthorization(storage);
  const token = application?.token ?? await UserOAuthRouter.getAccessTokenAndRefreshIfExpired(storage);
  if (!token) throw Error('Account sign-in required for team task IDs');
  const client = createPublicApiClient({ baseUrl: getAppBaseUrl(), credentials: 'omit', headers: createBearerAuthHeaders(token) });
  const result = await client.invoke('/companies/teams/:teamId/task-ids', { teamId, ...operation }, { signal: AbortSignal.timeout(10000) });
  if (await requireConfiguredTeamId(storage) !== teamId) throw Error('Enrolled team changed');
  if (!/^[A-Z][A-Z0-9]{1,9}$/.test(result.prefix) || !Number.isSafeInteger(result.nextNumber) || result.nextNumber < 1 || !Number.isSafeInteger(result.revision) || typeof result.canManage !== 'boolean' ||
    (operation.action === 'reserve' && (!/^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$/.test(result.ticketId ?? '') || !Number.isSafeInteger(result.ticketNumber))))
    throw Error('Invalid team task ID response');
  return result;
}
