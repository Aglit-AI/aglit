import { useState } from 'react';
import type { ToolExecutionRecord } from '@aglit-ai/types';
import { FormattedToolRequestAndResponse } from '../components/chat/FormattedToolRequestAndResponse';
import { TimelineToolPreviewProvider } from '../components/chat/tool-previews/TimelineToolPreviewContext';

const code = `export function greeting(name: string) {\n  return \`Hello, \${name}!\`;\n}\n\nconsole.log(greeting('Aglit'));`;
const promotionArgs = { pipeline_id: 'website', run_id: 'preview-run', source_commit: 'a'.repeat(40), environment: 'staging', request_id: 'preview-promotion' };
const promotionRun = { id: 'preview-run', sourceCommit: 'a'.repeat(40), nodes: [{ key: 'build', name: 'Build' }, { key: 'staging', name: 'Staging' }, { key: 'production', name: 'Production' }], commands: [{ key: 'build', status: 'succeeded', attempts: [{ attempt: 1, closureConfirmed: true }] }, { key: 'staging', status: 'pending', attempts: [] }, { key: 'production', status: 'pending', attempts: [] }], promotionReceipts: [{ requestId: 'preview-promotion', binding: { runId: 'preview-run', sourceCommit: 'a'.repeat(40), environment: 'staging' }, commandIds: ['staging'] }] };
const exampleCapacity = {
  status: 'available', observed_at: '2026-11-19T22:56:18Z', incomplete: false,
  active_count: 2, queued_count: 1, paused_count: 0,
  device: { metrics_captured_at: '2026-11-19T22:56:18Z', cpu_percent: 96.8,
    memory_percent: 82.8, disk_free_bytes: 320765931520, active_provider_count: 9,
    max_concurrent_providers: null, available_provider_slots: null,
    load_status: 'pressured', resource_pressure: { pressured: true } },
};
const cases = [
  { label: 'Send a chat message', tool: 'p1_chat', action: 'send_message', name: 'Chat',
    reason: 'Send a project update.', args: {
      session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', employee_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      client_message_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      message: 'Reply only with the words Mike received the synced project.',
      model_connection_source: 'device', provider: 'codex', chat_model: 'gpt-6.2-sol', completion_mode: 'queued', focus: false,
    }, result: { success: true, queued: true } },
  { label: 'Goal progress', tool: 'get_goal', action: '', name: 'Goal',
    reason: 'Check the current goal.', args: {},
    result: { goal: { objective: 'Make tool results readable on phones.', status: 'active',
      tokensUsed: 12400, tokenBudget: 40000, timeUsedSeconds: 430 }, remainingTokens: 27600 } },
  { label: 'Goal without a budget', tool: 'functions.update_goal', action: '', name: 'Goal',
    reason: 'Record the goal status.', args: { status: 'blocked' },
    result: { content: [{ type: 'text', text: JSON.stringify({ goal: {
      objective: 'Verify the original device preview.', status: 'blocked', tokensUsed: 2500, timeUsedSeconds: 92 } }) }] } },
  { label: 'Pending requests', tool: 'p1_chat', action: 'list_pending_requests', name: 'Chat',
    reason: 'Check pending decisions.', args: {},
    result: { success: true, conversations: [{ title: 'Website improvements', pendingApprovals: [
      { type: 'tool', status: 'pending', approvalRequest: 'Can I publish the inspected changes to the existing review?' },
      { type: 'input', status: 'pending', message: 'Which page should be the default home page?' },
    ] }] } },
  { label: 'Device discovery', tool: 'p1_employee', action: 'list_devices', name: 'Devices',
    reason: 'Find registered devices.', args: {},
    result: { success: true, action: 'list_devices', employees: [{ employee_id: 'example-employee', devices: [
      { displayName: 'MacBook Pro', platform: 'mac', kind: 'laptop', availability: 'online', capabilityLabels: ['View screen', 'Type text'] },
      { displayName: 'iPhone', platform: 'ios', kind: 'phone', availability: 'unknown', capabilityLabels: ['View screen', 'Device buttons'] },
    ] }] } },
  { label: 'PDF form inspection', tool: 'p1_pdf', action: 'inspect', name: 'PDF',
    reason: 'Inspect the form fields.', args: { pdfPath: '/example/application.pdf' },
    result: { success: true, action: 'inspect', pdfPath: '/example/application.pdf', pageCount: 3, fields: [
      { name: 'Applicant name', type: 'text', page: 1 }, { name: 'Email address', type: 'text', page: 1 },
      { name: 'Consent', type: 'checkbox', page: 3 } ] } },
  { label: 'PDF changes', tool: 'p1_pdf', action: 'fill', name: 'PDF',
    reason: 'Fill the requested fields.', args: { pdfPath: '/example/application.pdf' },
    result: { success: true, action: 'fill', pdfPath: '/example/application.pdf', outputPath: '/example/application-filled.pdf',
      applied: [{ fieldName: 'Applicant name', type: 'text' }, { fieldName: 'Consent', type: 'checkbox' }] } },
  { label: 'Create a goal', tool: 'create_goal', action: '', name: 'Goal',
    reason: 'Set the next objective.', args: { objective: 'Verify the readable tool cards.', token_budget: 12000 },
    result: { goal: { objective: 'Verify the readable tool cards.', status: 'active', tokensUsed: 0, tokenBudget: 12000, timeUsedSeconds: 0 } } },
  { label: 'No pending requests', tool: 'p1_chat', action: 'list_pending_requests', name: 'Chat',
    reason: 'Check pending decisions.', args: {}, result: { success: true, conversations: [] } },
  { label: 'Computer resources', tool: 'p1_employee', action: 'computer_load', name: 'Employees',
    reason: 'Check available resources.', args: {},
    result: { success: true, action: 'computer_load', employee: { name: 'Agle' }, capacity: exampleCapacity } },
  { label: 'Team resources', tool: 'p1_employee', action: 'list', name: 'Employees',
    reason: 'Find an available computer.', args: {},
    result: { success: true, action: 'list', employees: [], teammates: [
      { name: 'Mike', capacity: { ...exampleCapacity, active_count: 0, queued_count: 0,
        device: { ...exampleCapacity.device, cpu_percent: 46, memory_percent: 73,
          disk_free_bytes: 21316653056, active_provider_count: 0, load_status: 'nominal',
          resource_pressure: { pressured: false } } } }] } },
  { label: 'Tool documentation', tool: 'p1_system', action: 'view_action_input_schema', name: 'System',
    reason: 'Inspect supported inputs.', args: { tool_name: 'p1_employee', tool_action: 'computer_load' },
    result: { toolName: 'p1_employee', toolAction: 'computer_load', inputSchema: {
      type: 'object', required: ['action', 'employee_id'], properties: {
        action: { type: 'string', description: 'Read a computer resource snapshot.' },
        employee_id: { type: 'string', description: 'The employee whose computer you want to inspect.' },
      } } } },
  { label: 'Goal completed', tool: 'update_goal', action: '', name: 'Update goal',
    reason: '', args: { status: 'complete' },
    result: { content: [{ type: 'text', text: JSON.stringify({ goal: {
      objective: 'Remove the six listed QA project registrations and verify the protected projects remain.',
      status: 'complete', tokensUsed: 57448, timeUsedSeconds: 158 }, remainingTokens: null }) }] } },
  { label: 'Goal created (no budget)', tool: 'create_goal', action: '', name: 'Create goal',
    reason: '', args: { objective: 'Remove the four remaining QA registrations and verify the final project list.' },
    result: { content: [{ type: 'text', text: JSON.stringify({ goal: {
      objective: 'Remove the four remaining QA registrations and verify the final project list.',
      status: 'active', tokensUsed: 0, timeUsedSeconds: 0 }, remainingTokens: null }) }] } },
  { label: 'Checklist view', tool: 'p1_todo', action: 'view', name: 'Todo',
    reason: 'Checking completed checklist', args: {},
    result: { content: [{ type: 'text', text: 'Todo List:' }], _meta: { toolName: 'p1_todo', result: { items: [
      { id: 't1', content: 'Remove the six authorized project registrations.', status: 'completed', completionSummary: 'All six remove_project calls succeeded; a fresh list confirms they are gone.' },
      { id: 't2', content: 'Check whether _Provider Accounts is a duplicate.', status: 'in_progress' },
      { id: 't3', content: 'Verify the protected projects remain.', status: 'pending' },
      { id: 't4', content: 'Delete the source folders.', status: 'cancelled', cancelledReason: 'The user asked to keep all files.' },
    ], summary: { total: 4, pending: 1, inProgress: 1, completed: 1, cancelled: 1 } } } } },
  { label: 'Checklist add', tool: 'p1_todo', action: 'add', name: 'Todo',
    reason: 'Planning cleanup', args: { items: ['Remove the four remaining QA registrations.', 'Verify the final project list.'] },
    result: { content: [{ type: 'text', text: 'Added 2 todo(s)' }], _meta: { toolName: 'p1_todo', result: {
      addedCount: 2, addedItems: [{ id: 'a1', content: 'Remove the four remaining QA registrations.' }, { id: 'a2', content: 'Verify the final project list.' }],
      summary: { total: 4, pending: 3, inProgress: 0, completed: 1, cancelled: 0 } } } } },
  { label: 'Checklist item done', tool: 'p1_todo', action: 'mark_done', name: 'Todo',
    reason: 'Recording verified cleanup', args: { todoId: 'a1', completionSummary: 'Removed all four QA IDs; a fresh project list confirms they are gone.' },
    result: { content: [{ type: 'text', text: 'Marked done' }], _meta: { toolName: 'p1_todo', result: {
      success: true, todoId: 'a1', content: 'Remove the four remaining QA registrations.', status: 'completed',
      completionSummary: 'Removed all four QA IDs; a fresh project list confirms they are gone.' } } } },
  { label: 'Task status update', tool: 'p1_task', action: 'update', name: 'Task',
    reason: 'Tracking cleanup follow-up', args: { taskId: '811b7381', status: 'active' },
    result: { content: [{ type: 'text', text: 'Task updated (active): Remove leftover synced projects [EFTO-377]' }], _meta: { toolName: 'p1_task', result: {
      success: true, action: 'update', task: { id: '811b7381', name: 'Remove leftover synced projects', status: 'active', ticketId: 'EFTO-377',
        description: 'The agent added unfinished work to this task.' } } } } },
  { label: 'Promote to Staging (example)', tool: 'p1_pipeline', action: 'promote', name: 'Pipelines', reason: 'Promote the verified candidate.', args: promotionArgs, result: promotionRun },
  { label: 'Promotion conflict (example)', tool: 'p1_pipeline', action: 'promote', name: 'Pipelines', reason: 'Promote the verified candidate.', args: promotionArgs, result: { success: false, error: 'Pipeline candidate changed; refresh before promoting' } },
  { label: 'Synced projects', tool: 'p1_system', action: 'get_team_projects', name: 'System',
    reason: 'Check synced projects.', args: { employee_id: 'example-employee' },
    result: { content: [{ type: 'text', text: JSON.stringify({ action: 'get_team_projects', success: true, projects: [], sync_unavailable: false,
      team_projects: [{ id: 'aa9dd038-20df-4bd5-b83a-086477c62b00', name: 'aglit-ai', path: '/Users/example/aglit-ai/aglit-ai', enabled: true },
        { id: 'ea4951e7-59c6-5cc4-a01c-89f8589adc37', name: 'Drive sync QA', path: '/Users/example/aglit-ai/Drive sync QA', enabled: false }] }) }] } },
  { label: 'Remove a project', tool: 'p1_system', action: 'remove_project', name: 'System',
    reason: 'Remove the QA project.', args: { employee_id: 'example-employee', team_id: '', project_id: 'ea4951e7-59c6-5cc4-a01c-89f8589adc37' },
    result: { action: 'remove_project', success: true, project_id: 'ea4951e7-59c6-5cc4-a01c-89f8589adc37', project_name: 'Drive sync QA', sync_enabled: false,
      selected: '/Users/example/aglit-ai/aglit-ai', projects: [], sync_unavailable: false,
      team_projects: [{ id: 'aa9dd038-20df-4bd5-b83a-086477c62b00', name: 'aglit-ai', path: '/Users/example/aglit-ai/aglit-ai', enabled: true }] } },
  { label: 'Remove a project (error)', tool: 'p1_system', action: 'remove_project', name: 'System',
    reason: 'Remove the QA project.', args: { employee_id: 'example-employee', project_id: '00000000-0000-4000-8000-000000000000' },
    result: { content: [{ type: 'text', text: 'Choose an exact registered project in this team' }], isError: true } },
  { label: 'Read a file', tool: 'p1_file', action: 'view', name: 'File',
    reason: 'Read the greeting implementation.', args: { path: '/workspace/greeting.ts' },
    result: { filePath: '/workspace/greeting.ts', content: code, totalLines: 5 } },
  { label: 'Review a change', tool: 'p1_file', action: 'patch', name: 'File',
    reason: 'Make the greeting personal.', args: { path: '/workspace/greeting.ts', previewDiff: '-  return "Hello!";\n+  return `Hello, ${name}!`;' },
    result: { success: true } },
  { label: 'Run a command', tool: 'exec_command', action: 'type', name: 'Terminal',
    reason: 'Check the greeting output.', args: { cmd: 'node greeting.js' },
    metadata: { source: 'codex-lifecycle-hook', terminal: { command: 'node greeting.js', output: 'Hello, Aglit!\nProcess exited with code 0' } },
    result: { content: [{ type: 'text', text: 'Hello, Aglit!\nProcess exited with code 0' }] } },
  { label: 'Browser screenshot', tool: 'p1_browser', action: 'view', name: 'Chrome',
    reason: 'Inspect the extension page.', args: {},
    result: { _meta: { screenshotPath: '/remote-access/chrome-extension-step-extensions-page.png' } } },
];

export default function ToolPreviewsPreview() {
  const [response, setResponse] = useState(true);
  return (
    <main className="min-h-screen bg-neutral-100 p-3 sm:p-6 text-neutral-950">
      <div className="mx-auto max-w-[860px] space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div><h1 className="text-lg font-semibold">Tool previews</h1><p className="text-xs text-neutral-500">Example data in the shared chat renderer</p></div>
          <div className="flex gap-1 rounded-lg border bg-white p-1">
            {[false, true].map(value => <button key={String(value)} type="button"
              aria-pressed={response === value} onClick={() => setResponse(value)}
              className={`rounded px-3 py-1.5 text-xs ${response === value ? 'bg-neutral-900 text-white' : 'text-neutral-600'}`}>
              {value ? 'Results' : 'Requests'}
            </button>)}
          </div>
        </header>
        <div className="grid grid-cols-1 gap-4 min-[560px]:grid-cols-2">
          {cases.map((item, index) => {
            const args = { action: item.action, ...item.args, x_aglit_ai_tool_reason: item.reason };
            const execution = { id: `preview-${index}`, filePath: '', toolName: item.tool, arguments: args,
              result: response ? item.result : undefined, isError: false,
              timestamp: new Date('2026-11-02T16:00:00Z'),
              metadata: { displayName: item.name, toolReason: item.reason, ...('metadata' in item ? item.metadata : {}) },
              presentation: { resolvedToolId: item.tool, displayName: item.name, reason: item.reason },
              fullToolData: { request: { arguments: args }, response: response ? item.result : undefined },
            } as ToolExecutionRecord;
            return <section key={item.label} className="min-w-0 rounded-xl border border-neutral-200 bg-white p-3" aria-label={item.label}>
              <h2 className="mb-3 text-xs font-medium text-neutral-500">{item.label}</h2>
              <TimelineToolPreviewProvider>
                <FormattedToolRequestAndResponse execution={execution} showRequest={!response} showResponse={response} showHeader />
              </TimelineToolPreviewProvider>
            </section>;
          })}
        </div>
      </div>
    </main>
  );
}
