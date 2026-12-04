import type { FileStorageManager } from '../core/file-storage-manager';
import type { DashboardRefreshRequest } from './project-dashboard';
import { userModelConnections } from './user-model-connections';

export async function runDashboardRefreshModel(
  storage: FileStorageManager,
  ownerEmail: string,
  request: DashboardRefreshRequest,
  assertProjectAccess: () => Promise<void>,
): Promise<void> {
  const service = await userModelConnections(storage, ownerEmail);
  const snapshot = await service.snapshot();
  const connection = snapshot.connections.find(entry => entry.id === snapshot.selection.connection_id && entry.available);
  const preferred = snapshot.preferred_connection_id;
  const model = connection?.models[0];
  if (!preferred || !connection || !model || (preferred !== connection.id && !connection.connection_ids?.includes(preferred))) {
    throw Error('Select an available model connection before refreshing a dashboard.');
  }
  const project = await request.readProjectRevision();
  await assertProjectAccess();
  const { response, release } = await service.dispatch({
    connection_id: connection.id,
    model: model.id,
    instructions: 'Run the dashboard refresh prompt against the provided read-only project revision data. No other project records, tools or network access are available. Return a short plain-text result.',
    input: JSON.stringify({ dashboardId: request.dashboardId, project, refreshPrompt: request.prompt }),
    tools: [],
    tool_choice: 'none',
    store: false,
    stream: false,
    max_output_tokens: 512,
  }, AbortSignal.timeout(25_000));
  try {
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw Error('Dashboard refresh model is unavailable.');
    }
    const result = await response.json();
    if (result?.status !== 'completed' || !Array.isArray(result.output) || !result.output.some((item: { type?: string; role?: string; content?: unknown }) =>
      item?.type === 'message' && item.role === 'assistant' && Array.isArray(item.content) &&
      item.content.some(part => part?.type === 'output_text' && typeof part.text === 'string' && part.text.trim()))) {
      throw Error('Dashboard refresh did not complete.');
    }
  } finally {
    await response.body?.cancel().catch(() => undefined);
    await release();
  }
}
