import { useState } from 'react';
import type { ToolExecutionRecord } from '@aglit-ai/types';
import { FormattedToolRequestAndResponse } from '../components/chat/FormattedToolRequestAndResponse';
import { TimelineToolPreviewProvider } from '../components/chat/tool-previews/TimelineToolPreviewContext';

const code = `export function greeting(name: string) {\n  return \`Hello, \${name}!\`;\n}\n\nconsole.log(greeting('Aglit'));`;
const promotionArgs = { pipeline_id: 'website', run_id: 'preview-run', source_commit: 'a'.repeat(40), environment: 'staging', request_id: 'preview-promotion' };
const promotionRun = { id: 'preview-run', sourceCommit: 'a'.repeat(40), nodes: [{ key: 'build', name: 'Build' }, { key: 'staging', name: 'Staging' }, { key: 'production', name: 'Production' }], commands: [{ key: 'build', status: 'succeeded', attempts: [{ attempt: 1, closureConfirmed: true }] }, { key: 'staging', status: 'pending', attempts: [] }, { key: 'production', status: 'pending', attempts: [] }], promotionReceipts: [{ requestId: 'preview-promotion', binding: { runId: 'preview-run', sourceCommit: 'a'.repeat(40), environment: 'staging' }, commandIds: ['staging'] }] };
const cases = [
  { label: 'Promote to Staging (example)', tool: 'p1_pipeline', action: 'promote', name: 'Pipelines', reason: 'Promote the verified candidate.', args: promotionArgs, result: promotionRun },
  { label: 'Promotion conflict (example)', tool: 'p1_pipeline', action: 'promote', name: 'Pipelines', reason: 'Promote the verified candidate.', args: promotionArgs, result: { success: false, error: 'Pipeline candidate changed; refresh before promoting' } },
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
