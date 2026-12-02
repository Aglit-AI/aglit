import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RuntimeAPI } from '../api/runtime-api';
import { p1_systemTools } from '../generated/tool-client';
import { ApprovalOversightDialog } from '../components/ApprovalOversightDialog';
import type { OpenTodoChat, OversightItem, ReviewChat } from '../components/approvalOversightModel';

/*
 * The real Notifications dialog on fixed data: chats are answered by a stub, and
 * each card's screen is seeded (the stub refuses screen reads, so the seed stays).
 */
const device = 'preview-device';
const employee = 'preview-agent';
const previewSystem = p1_systemTools.system;
p1_systemTools.system = ((args, reason, scope) => {
  if (args.action === 'model_proxy_read' && args.model_action === 'catalog' && scope?.deviceId === 'preview-colleague-device') {
    return Promise.resolve({ success: true, data: { catalog_result: {
      success: true, settings: { provider: 'codex', useModelProxy: false },
      catalog: { models: [{ provider: 'codex', id: 'gpt-5', name: 'GPT-5' }] },
    } } }) as unknown as ReturnType<typeof previewSystem>;
  }
  return previewSystem(args, reason, scope);
}) as typeof previewSystem;
const terminal = (lines: string[]) => ({ kind: 'terminal', label: 'Terminal', text: lines.join('\n') });
const browserSvg = `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="780" height="1400">
<rect width="780" height="1400" fill="#f4f4f5"/><rect x="24" y="110" width="732" height="44" rx="10" fill="#fff"/>
<text x="44" y="139" font-family="sans-serif" font-size="20" fill="#737373">staging.aglit.ai/settings/folders</text>
<rect x="24" y="180" width="732" height="520" rx="16" fill="#fff"/>
${[88, 64, 52, 40, 31, 22].map((w, i) => `<rect x="56" y="${240 + i * 70}" width="${w * 6}" height="22" rx="6" fill="#0ea5e9" opacity=".75"/>`).join('')}
</svg>`)}`;
const screens: Record<string, unknown> = {
  'preview-approval': terminal(['~/Projects/monorepo (dev-swarm)', '$ node_modules/.bin/tsc -p packages/runtime-ui --noEmit', '✓ no errors in 41.2s',
    '$ git diff --stat origin/dev-swarm', ' runtime-ui/src/motion.css            | 48 +++++---', ' runtime-ui/src/components/Dialog.tsx | 12 +-',
    ' 2 files changed, 41 insertions(+), 19 deletions(-)', '$ git push origin HEAD:dev-swarm']),
  'preview-question': { kind: 'image', label: 'Browser', src: browserSvg },
  'preview-stuck': terminal(['$ git status --short', ' M packages/runtime-ui/src/motion.css', ' M packages/runtime-ui/src/components/Dialog.tsx',
    '$ git log --oneline -1', 'a0e0b32b2dcb Merge dev-swarm into master']),
  'preview-review': { kind: 'image', label: 'Browser', src: browserSvg },
};

const queryClient = new QueryClient();
queryClient.setQueryData(['stuck-employee-destinations', device, employee], {
  employees: [['preview-colleague', { name: 'Jules', deviceId: 'preview-colleague-device' }]], blocked: [], unavailable: [],
});
for (const [sessionId, screen] of Object.entries(screens)) {
  queryClient.setQueryData(['notification-chat-screen', device, employee, sessionId], screen);
}

const requestedAt = new Date(Date.now() - 4 * 60_000).toISOString();
const said = (sessionId: string, lines: Array<['user' | 'assistant', string]>) => lines.map(([role, content], index) => ({
  id: `${sessionId}-m${index}`, role, content, timestamp: new Date(Date.now() - (lines.length - index) * 90_000).toISOString(),
  ...(role === 'user' && sessionId === 'preview-review' ? { metadata: {
    author: { kind: 'user', id: 'preview-requester', displayName: 'Jordan' },
  } } : {}),
}));
const transcripts: Record<string, Array<['user' | 'assistant', string]>> = {
  'preview-approval': [['user', 'Ship the motion changes to dev-swarm once the type-check passes.'],
    ['assistant', 'Type-check passed with no errors. Two files changed: motion.css and Dialog.tsx.'],
    ['assistant', 'Ready to push them to dev-swarm.']],
  'preview-question': [['user', 'Sign in to Staging and check the folders page.'],
    ['assistant', 'The Staging sign-in page is open. There are two saved accounts on this computer.'],
    ['assistant', 'Which account should I sign in with?']],
  'preview-stuck': [['user', 'Polish the UI motion and publish it.'],
    ['assistant', 'The motion tokens are in and the dialog uses them. I’ll verify the commit scope now.']],
  'preview-review': [['user', 'Find the largest folders and clear old caches.'],
    ['user', 'Please include the disk space after cleanup.'],
    ['assistant', '**Done.** Listed the 10 largest folders and cleared 6 GB of caches.']],
};
const chat = (sessionId: string, extra: Record<string, unknown>) => ({
  id: sessionId, employeeId: employee, agentName: 'Maya', messages: said(sessionId, transcripts[sessionId] ?? []), lastActivity: requestedAt,
  sessionContext: { deviceId: device, providerSettings: { chatModel: 'gpt-5' } }, ...extra,
});
const conversations: Record<string, unknown> = {
  'preview-approval': chat('preview-approval', {
    sessionContext: { deviceId: device, providerSettings: { chatModel: 'gpt-5', reasoningEffort: 'medium' }, reasoningEffortOverride: 'xhigh' },
    pendingApprovals: [{
    id: 'approval-1', type: 'tool', status: 'pending', sessionId: 'preview-approval', employeeId: employee,
    tool: { name: 'shell', arguments: { command: 'git push origin HEAD:dev-swarm' } },
    approvalRequest: 'Push 2 files to dev-swarm?', riskScore: 72,
  }] }),
  'preview-question': chat('preview-question', { pendingApprovals: [{
    id: 'question-1', type: 'manual', status: 'pending', sessionId: 'preview-question', employeeId: employee,
    message: 'Which account should I sign in with?',
    userInputRequest: { questions: [{ id: 'account', question: 'Which account should I sign in with?',
      options: [{ label: 'QA account' }, { label: "Allen's account" }] }] },
  }] }),
  'preview-stuck': chat('preview-stuck', {}),
  'preview-review': chat('preview-review', {}),
};
const realGetChat = RuntimeAPI.prototype.getChat;
RuntimeAPI.prototype.getChat = async function previewGetChat(this: RuntimeAPI, sessionId: string, ...rest: unknown[]) {
  const read = rest[1] as { includeMessages?: boolean } | undefined;
  const options = rest[3] as { silentReconnect?: boolean; revalidateAuthorization?: boolean } | undefined;
  const conversation = conversations[sessionId];
  if (!conversation) return realGetChat.call(this, sessionId, ...(rest as [never]));
  // Screen refreshes are refused so the seeded screen stays; the chat timeline is answered.
  if (options?.silentReconnect && !options.revalidateAuthorization && !read?.includeMessages) throw new Error('Preview keeps the seeded screen.');
  return { success: true, conversation } as never;
} as typeof realGetChat;

const context = (sessionId: string, ticketId: string, taskName: string) => ({
  deviceId: device, employeeId: employee, sessionId, ticketId, taskName, taskId: `task-${sessionId}`,
  chatPath: `/employees/${employee}/chat?session=${sessionId}`,
});
const items: OversightItem[] = [
  { ...context('preview-approval', 'AGLI-61', 'Ship notifications'), kind: 'approval', id: 'approval-1', toolName: 'shell',
    reason: 'Push the motion changes', requestedAt, canApprove: true },
  { ...context('preview-question', 'AGLI-64', 'Staging sign-in'), kind: 'clarification', id: 'question-1',
    question: 'Which account should I sign in with?', requestedAt },
];
const todoChats: OpenTodoChat[] = [{
  ...context('preview-stuck', 'EFTO-361', 'Polish UI motion'), openTodoCount: 1,
  lastReply: new URLSearchParams(location.search).has('long')
    ? `Done: Updated the notification motion.\n\nLeft: Verify the following screens.\n\n${Array.from({ length: 36 }, (_, index) => `- Check notification ${index + 1} with the dialog open.`).join('\n')}\n\nNeeded from you: Choose how to finish this task.`
    : 'The motion tokens are in and the dialog uses them. I’ll verify the commit scope now.',
  openTodos: [{ id: 't3', content: 'Publish the motion changes', status: 'in_progress', type: 'todo' }],
}];
const proof = (id: string, content: string, image?: string) => ({
  id, content, status: 'completed', type: 'todo', completionSummary: `${content} — checked on Staging.`,
  ...(image ? { proof: { assetUri: image, mimeType: 'image/svg+xml', thumbnailAssetUri: image } } : {}),
});
const reviewChats: ReviewChat[] = [{
  ...context('preview-review', 'AGLI-52', 'Largest folders'),
  lastReply: '**Done.** Listed the 10 largest folders and cleared 6 GB of caches.\n\nCheck:\n- Top folders list\n- Caches cleared\n- Disk usage after',
  todos: [proof('r1', 'Top folders', browserSvg), proof('r2', 'Caches cleared', browserSvg), proof('r3', 'Disk after')],
}];

export default function NotificationStagePreview() {
  const tab = new URLSearchParams(window.location.search).get('tab');
  return <QueryClientProvider client={queryClient}>
    <main className="min-h-screen bg-neutral-200" data-preview-tab={tab ?? 'attention'}>
      <ApprovalOversightDialog isOpen onClose={() => undefined} items={items} todoChats={todoChats} reviewChats={reviewChats}
        onDecision={async row => ({ id: row.id, status: row.id === 'approval-1' && tab === 'race' ? 'already_resolved' : 'approved' })}
        onResolved={() => undefined} />
    </main>
  </QueryClientProvider>;
}
