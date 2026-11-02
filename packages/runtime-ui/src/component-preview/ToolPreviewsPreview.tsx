import { useState } from 'react';
import type { ToolExecutionRecord } from '@aglit-ai/types';
import { FormattedToolRequestAndResponse } from '../components/chat/FormattedToolRequestAndResponse';
import { TimelineToolPreviewProvider } from '../components/chat/tool-previews/TimelineToolPreviewContext';

const code = `export function greeting(name: string) {\n  return \`Hello, \${name}!\`;\n}\n\nconsole.log(greeting('Aglit'));`;
const cases = [
  { label: 'Read a file', tool: 'p1_file', action: 'view', name: 'File',
    reason: 'Read the greeting implementation.', args: { path: '/workspace/greeting.ts' },
    result: { filePath: '/workspace/greeting.ts', content: code, totalLines: 5 } },
  { label: 'Review a change', tool: 'p1_file', action: 'patch', name: 'File',
    reason: 'Make the greeting personal.', args: { path: '/workspace/greeting.ts', previewDiff: '-  return "Hello!";\n+  return `Hello, ${name}!`;' },
    result: { success: true } },
  { label: 'Run a command', tool: 'p1_terminal', action: 'type', name: 'Terminal',
    reason: 'Check the greeting output.', args: { text: 'node greeting.js', submit_command: true },
    result: { _meta: { output: 'Hello, Aglit!\nProcess exited with code 0', action: 'type', terminal: { output: 'Hello, Aglit!\nProcess exited with code 0' } } } },
  { label: 'Open a page', tool: 'p1_browser', action: 'navigate', name: 'Browser',
    reason: 'Open the project documentation.', args: { url: 'https://example.com/docs' },
    result: { success: true, url: 'https://example.com/docs', title: 'Project documentation' } },
  { label: 'List open apps', tool: 'p1_desktop', action: 'list_apps', name: 'Desktop',
    reason: 'Find the document window.', args: {}, result: { applications: [
      { name: 'TextEdit', windows: [{ title: 'Project notes' }] },
      { name: 'Chrome', windows: [{ title: 'Project documentation' }] },
    ] } },
  { label: 'Inspect a system prompt', tool: 'p1_codex_computer', action: 'inspect_system_prompt', name: 'Desktop',
    reason: 'Identify the keychain access request.', args: {}, result: { structuredContent: {
      status: 'pending', prompt: { app_id: 'com.apple.SecurityAgent',
        text: 'Build Helper wants to access the “release-signing” keychain item.',
        buttons: ['Deny', 'Allow'], requires_authentication: true },
    } } },
  { label: 'Connected tool', tool: 'connected_tool_example', action: 'lookup', name: 'Project lookup',
    reason: 'Find the current project status.', args: {}, result: { summary: 'Website refresh is ready for review. Three tasks are complete.' } },
  { label: 'A failed action', tool: 'connected_tool_example', action: 'lookup', name: 'Project lookup',
    reason: 'Find the current project status.', args: {}, result: { error: 'The service could not be reached. Try again when the connection is restored.' }, error: true },
];

export default function ToolPreviewsPreview() {
  const [response, setResponse] = useState(true);
  return (
    <main className="min-h-screen bg-neutral-100 p-6 text-neutral-950">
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
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {cases.map((item, index) => {
            const args = { action: item.action, ...item.args, x_aglit_ai_tool_reason: item.reason };
            const execution = { id: `preview-${index}`, toolName: item.tool, arguments: args,
              result: response ? item.result : undefined, isError: response && item.error,
              timestamp: new Date('2026-11-02T16:00:00Z'),
              metadata: { displayName: item.name, toolReason: item.reason },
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
