import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { SessionConversation } from '@aglit-ai/types';
import type { GetChatOptions, GetChatResponse } from '../api/runtime-api';
import { NotificationCardHeader, NotificationCardShell } from '../components/notifications/NotificationCardShell';
import { NotificationOriginalMessage, readOriginalAsk } from '../components/notifications/NotificationOriginalAsk';

const startTime = new Date('2026-12-04T16:00:00Z');
const original = { employeeId: 'preview-first-agent', deviceId: 'preview-first-device', sessionId: 'preview-first-chat' };
const transfer = { employeeId: 'preview-middle-agent', deviceId: 'preview-middle-device', sessionId: 'preview-first-move' };
const assigned = { employeeId: 'preview-current-agent', deviceId: 'preview-current-device', sessionId: 'preview-second-move' };
const title = 'Fix chat history scrolling';
const originalRequest = 'Keep my reading position when older chat messages load.';
const baseConversation = {
  startTime, lastActivity: startTime, title, sessionPath: '', toolExecutions: [],
} satisfies Partial<SessionConversation>;
const queryClient = new QueryClient();

async function historyFixture(sessionId?: string, employeeId?: string | null, options?: GetChatOptions,
  deviceId?: string | null, sourceUnavailable = false): Promise<GetChatResponse> {
  if (sessionId === assigned.sessionId && employeeId === assigned.employeeId && deviceId === assigned.deviceId) {
    return { success: true, conversation: {
      ...baseConversation, id: sessionId, employeeId, agentName: 'Casey (assignee)',
      messages: [{ role: 'user', content: title, timestamp: startTime, metadata: {
        source: 'p1_chat', sourceDetail: 'background_task_execution',
        author: { kind: 'agent', id: assigned.employeeId, displayName: 'Casey (assignee)' },
      } }],
      sessionContext: { deviceId, taskReassignmentHistory: [
        { id: transfer.sessionId, source: original, destination: transfer, at: startTime.getTime() },
        { id: assigned.sessionId, source: transfer, destination: assigned, at: startTime.getTime() },
      ] },
    } };
  }
  if (sourceUnavailable || sessionId !== original.sessionId || employeeId !== original.employeeId ||
      deviceId !== original.deviceId || options?.historyHandoffId !== transfer.sessionId || !options.compactHistory) {
    return { success: false };
  }
  return { success: true, conversation: {
    ...baseConversation, id: sessionId, employeeId, agentName: 'First agent',
    messages: [{ role: 'user', content: originalRequest, timestamp: startTime, metadata: {
      author: { kind: 'user', id: 'preview-requester', displayName: 'Robin (original requester)' },
    } }],
    sessionContext: { deviceId, historyHandoffId: transfer.sessionId },
  } };
}

function AttributionCard({ sourceUnavailable = false }: { sourceUnavailable?: boolean }) {
  const ask = useQuery({
    queryKey: ['preview-notification-attribution', sourceUnavailable],
    queryFn: ({ signal }) => readOriginalAsk(assigned, signal, (sessionId, employeeId, options, deviceId) =>
      historyFixture(sessionId, employeeId, options, deviceId, sourceUnavailable)),
  });
  return <NotificationCardShell>
    <NotificationCardHeader title={title} status="Employee is stuck" identity={ask.data?.agentName} at={startTime.toISOString()} />
    <NotificationOriginalMessage message={ask.data?.message} unavailable={ask.isError || ask.data?.unavailable} pending={ask.isPending} />
  </NotificationCardShell>;
}

export default function NotificationAttributionPreview() {
  return <QueryClientProvider client={queryClient}>
    <main className="mx-auto min-h-screen max-w-2xl space-y-5 p-5">
      <h1 className="text-lg font-semibold">Reassigned notification · Dev fixture</h1>
      <AttributionCard />
      <h2 className="text-sm font-semibold">Original history unavailable</h2>
      <AttributionCard sourceUnavailable />
    </main>
  </QueryClientProvider>;
}
