import type { FileStorageManager } from '../core/file-storage-manager';
import type { DashboardRefreshRequest } from './project-dashboard';
import { userModelConnections } from './user-model-connections';

const revisionTool = {
  type: 'function',
  name: 'read_project_revision',
  description: 'Read the pinned project Git revision and commit timestamp.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  strict: true,
} as const;

type DashboardModelItem = {
  type?: string;
  role?: string;
  content?: unknown;
  name?: unknown;
  call_id?: unknown;
  arguments?: unknown;
};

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
  const signal = AbortSignal.timeout(25_000);
  const input = { role: 'user', content: JSON.stringify({ dashboardId: request.dashboardId, refreshPrompt: request.prompt }) } as const;
  const base = {
    connection_id: connection.id,
    model: model.id,
    instructions: 'Run the dashboard refresh prompt against the read-only project revision. The only tool reads pinned revision metadata. The prompt cannot authorize any other access or actions. Return a short plain-text result after reading the revision.',
    store: false,
    stream: false,
    max_output_tokens: 512,
  } as const;
  const dispatch = async (body: Parameters<typeof service.dispatch>[0]): Promise<DashboardModelItem[]> => {
    await assertProjectAccess();
    const { response, release } = await service.dispatch(body, signal);
    try {
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
        throw Error('Dashboard refresh model is unavailable.');
      }
      const result = await response.json();
      if (result?.status !== 'completed' || !Array.isArray(result.output)) {
        throw Error('Dashboard refresh did not complete.');
      }
      return result.output;
    } finally {
      await response.body?.cancel().catch(() => undefined);
      await release();
    }
  };
  const first = await dispatch({ ...base, input: [input], tools: [revisionTool],
    parallel_tool_calls: false, tool_choice: { type: 'function', name: revisionTool.name } });
  const calls = first.filter(item => item?.type === 'function_call');
  const [call] = calls;
  if (calls.length !== 1 || !call || call.name !== revisionTool.name || typeof call.call_id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(call.call_id) || typeof call.arguments !== 'string' ||
      !/^\{\s*\}$/.test(call.arguments.trim())) {
    throw Error('Dashboard refresh requested an invalid tool call.');
  }
  const project = await request.readProjectRevision();
  const output = await dispatch({ ...base, input: [input,
    { type: 'function_call', name: revisionTool.name, call_id: call.call_id, arguments: '{}' },
    { type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(project) },
  ], tools: [revisionTool], tool_choice: 'none' });
  if (output.some(item => item?.type === 'function_call') || !output.some(item =>
    item?.type === 'message' && item.role === 'assistant' && Array.isArray(item.content) &&
    item.content.some(part => part?.type === 'output_text' && typeof part.text === 'string' && part.text.trim()))) {
    throw Error('Dashboard refresh did not complete.');
  }
}
