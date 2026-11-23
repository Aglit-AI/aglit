import { useEffect, useMemo, useRef } from 'react';
import { managementComponents } from '../../../../../shared-ui/src/management/index';
import { pipelineStageComponents } from '../../../management/pipelines/stage-components';
import { appStyle, stageActivityStyle } from '../../../management/pipelines/styles';
import { readableToolSummary } from './readable-tool-summary';

type Data = Record<string, any>;
const record = (value: unknown): Data | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : null;
/** Decode audited live and restored MCP results, never fetch today's run for old evidence. */
export function readPipelineResult(value: unknown, depth = 0): Data | null {
  if (depth > 8) return null;
  if (typeof value === 'string') {
    try { return readPipelineResult(JSON.parse(value.replace(/\s*\[Tool Execution ID: [^\]]+\]/gu, '').replace(/^Tool execution successful:\s*/u, '').trim()), depth + 1); } catch { return null; }
  }
  const data = record(value);
  if (!data) return null;
  for (const nested of [data.structuredContent, data.result, record(data._meta)?.result, data.text, ...(Array.isArray(data.content) ? data.content.filter((block: Data) => block?.type === 'text').map((block: Data) => block.text) : [])]) {
    const decoded = readPipelineResult(nested, depth + 1);
    if (decoded) return decoded;
  }
  return ['commands', 'nodes', 'definition', 'pipelines', 'runs', 'run', 'success', 'error'].some(key => key in data) ? data : null;
}
const label = (value: unknown) => typeof value === 'string' ? value : '';
const states: Record<string, string> = { pending: 'Queued', queued: 'Queued', preparing: 'Preparing', running: 'Running', succeeded: 'Success', failed: 'Failed', blocked: 'Blocked', interrupted: 'Interrupted', skipped: 'Cancelled', cancelled: 'Cancelled', unknown: 'Unknown' };

export function PipelinePreview({ args, result, response, isError }: { args: Data; result?: unknown; response: boolean; isError?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const data = useMemo(() => response ? readPipelineResult(result) : null, [response, result]);
  useEffect(() => {
    if (!host.current) return;
    // Isolate the actual Pipeline page styles from the surrounding chat.
    const root = host.current.shadowRoot ?? host.current.attachShadow({ mode: 'open' });
    const previousScroll = root.querySelector('.preview')?.scrollTop ?? 0;
    root.replaceChildren();
    const { element, append } = managementComponents(root);
    const { stageCard } = pipelineStageComponents({ element, append });
    const style = element('style');
    style.textContent = appStyle + stageActivityStyle + `:host{display:block;--line:var(--aglit-color-border);--muted:var(--aglit-color-secondary);--ink:var(--aglit-color-text);font:10px/14px system-ui;color:var(--aglit-color-text)}.preview{max-height:144px;box-sizing:border-box;overflow:auto;padding:8px}.preview:focus-visible{outline:2px solid var(--aglit-color-focus);outline-offset:-2px}.preview p{margin:0 0 8px;overflow-wrap:anywhere}.release-stage{width:100%;padding:6px 8px;gap:4px 8px;background:var(--aglit-color-surface);margin-top:6px}.release-stage h3{font-size:11px}.workflow-detail{font-size:10px;line-height:14px}.status{font-size:10px;padding:2px 5px;white-space:normal;text-align:right}.step-connector{height:18px;font-size:14px}.target{outline:1px solid var(--aglit-color-focus);background:color-mix(in srgb,var(--aglit-color-info) 10%,var(--aglit-color-surface))}.error{color:var(--aglit-color-danger)}`;
    const body = element('div', undefined, 'preview'); body.tabIndex = 0;
    body.setAttribute('aria-label', 'Recorded Pipeline states'); append(root, style, body);
    const target = args.action === 'promote' ? label(args.environment) : '';
    const source = label(data?.sourceCommit ?? data?.run?.sourceCommit ?? args.source_commit ?? args.sourceCommit);
    const title = element('p', [label(data?.definition?.name ?? data?.name ?? args.pipeline_id ?? args.pipelineId) || 'Pipeline', source ? source.slice(0, 12) : ''].filter(Boolean).join(' · '));
    append(body, title);
    const failed = isError || data?.success === false || Boolean(data?.error);
    if (target) {
      const receipt = data?.id === args.run_id && data?.sourceCommit === args.source_commit && Array.isArray(data?.promotionReceipts) && data.promotionReceipts.find((item: Data) => item.requestId === args.request_id && item.binding?.runId === args.run_id && item.binding?.sourceCommit === args.source_commit && item.binding?.environment === target && item.binding?.expectedRevision === args.expected_revision);
      const status = failed ? 'Failed' : !response ? 'Requested' : receipt ? 'Promoted' : 'Not confirmed';
      const targetCommand = receipt && Array.isArray(data?.commands) ? data.commands.find((command: Data) => receipt.commandIds?.includes(command.key)) : null;
      const card = stageCard('Promotion → ' + target, status,
        receipt ? 'Promotion accepted' + (states[targetCommand?.status] ? ' · Stage: ' + states[targetCommand.status] : '. Execution has not been confirmed.') : !response ? 'Waiting for the operation result.' : failed ? readableToolSummary(result) || 'Operation failed.' : 'No matching promotion receipt was recorded.');
      if (!failed) card.classList.add('target'); append(body, card);
    } else if (failed) append(body, element('p', readableToolSummary(result) || 'Pipeline operation failed.', 'error'));
    const views = Array.isArray(data?.pipelines) ? data.pipelines : data ? [data] : [];
    let count = 0;
    for (const view of views.slice(0, 8)) {
      const run = record(view.run) ?? view;
      const steps = Array.isArray(view.definition?.steps) ? view.definition.steps : Array.isArray(view.steps) ? view.steps : Array.isArray(run.nodes) ? run.nodes : [];
      if (views.length > 1) append(body, element('p', label(view.definition?.name ?? view.name) || 'Pipeline'));
      for (const step of steps.slice(0, 32)) {
        const key = label(step.key ?? step.id);
        const command = Array.isArray(run.commands) ? run.commands.find((item: Data) => item.key === key) : null;
        const attempts = command?.attempts ?? (Array.isArray(view.attempts) ? view.attempts.filter((item: Data) => item.stepId === key && item.runId === run.id) : []);
        const attempt = attempts.at(-1);
        const rawStatus = step.cancellationRequested ? 'cancelled' : command?.status ?? attempt?.status ?? step.commandState;
        const status = run.historicalOnly && attempt?.closureConfirmed !== true ? 'Unknown' : states[rawStatus] ?? 'Not recorded';
        count++;
        // A flat result may contain parallel branches. Do not invent dependencies.
        const card = stageCard(label(step.name) || key, status, [step.workflow ? 'Workflow' : '', key.includes('/') ? key : '', attempt ? 'Attempt ' + (attempt.attempt ?? attempts.length) : ''].filter(Boolean).join(' · '));
        // Saved running observations are snapshots; do not animate them as live work.
        append(body, card);
      }
    }
    if (!count && !target && !failed) append(body, element('p', response ? Array.isArray(data?.pipelines) && !data.pipelines.length ? 'No pipelines registered on this device.' : readableToolSummary(result) || 'No stage states recorded.' : 'Waiting for Pipeline states.'));
    body.scrollTop = previousScroll;
  }, [args, data, isError, response, result]);
  return <div ref={host} data-pipeline-preview className="min-w-0 overflow-hidden rounded-lg border tool-preview-border tool-preview-surface" />;
}
