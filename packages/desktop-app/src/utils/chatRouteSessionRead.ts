import type { getRuntimeAPI } from '../api/runtime-api';
import type { ChatRouteScope } from './chatRouteTarget';

/** Route authorization checks must bypass prior authorized read coalescing. */
export async function readChatRouteSession(
  api: Pick<ReturnType<typeof getRuntimeAPI>, 'getChat'>,
  sessionId: string,
  scope: ChatRouteScope
): Promise<boolean> {
  try {
    const result = await api.getChat(
      sessionId,
      null,
      { includeMessages: false, includeToolExecutions: false },
      scope.workspaceId,
      scope.deviceId,
      { revalidateAuthorization: true }
    );
    if (result.success === false || !(result.chat || result.conversation)) {
      throw new Error('Chat unavailable');
    }
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 404) return false;
    throw error;
  }
}
