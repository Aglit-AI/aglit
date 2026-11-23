import type { ToolExecutionRecord } from '@aglit-ai/types';

import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import { getNativeActionLabel } from '../shared/nativeActionExecutions';

/** Native receipts contain safe summaries and optional saved evidence, not the
 * enclosing JavaScript request. Never substitute a current live stream for it. */
export function NativeActionPreview({ execution, response, frameSrc }: {
  execution: ToolExecutionRecord;
  response: boolean;
  frameSrc?: string | null;
}) {
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const result = execution.result as { content?: Array<{ type?: string; text?: string }> } | undefined;
  const label = getNativeActionLabel(execution);
  const summary = result?.content?.filter(item => item.type === 'text' && item.text)
    .map(item => item.text).join('\n');
  const target = [metadata?.tabName, metadata?.windowName, metadata?.appName]
    .find(value => typeof value === 'string' && value.trim());
  return (
    <div className="min-w-0 space-y-2 text-[11px] leading-relaxed tool-preview-text">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{label}</span>
        {response && execution.isError ? <span className="tool-preview-text-danger">Failed</span> : null}
      </div>
      {typeof target === 'string' ? <p className="break-words tool-preview-secondary">{target}</p> : null}
      {response && summary ? <pre className="max-h-[35vh] overflow-auto whitespace-pre-wrap break-words font-sans">{summary}</pre> : null}
      {frameSrc ? <ExpandableSecureImage src={frameSrc} alt={label} dialogTitle={label}
        className="max-h-[40vh] w-full rounded-md object-contain" /> : (
        <p className="tool-preview-secondary">No screenshot was recorded for this action.</p>
      )}
    </div>
  );
}
