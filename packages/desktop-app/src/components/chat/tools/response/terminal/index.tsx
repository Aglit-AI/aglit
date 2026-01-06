// Additional terminal response components - inline for efficiency
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle2, Eye, XCircle } from 'lucide-react';

import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

export { OpenTerminalResponse } from './OpenTerminalResponse';
export { TerminalTypeResponse } from './TerminalTypeResponse';

// p1_terminal (action=close)
export const CloseTerminalResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{
    success?: boolean;
    windowId?: string;
    sessionId?: string;
    shell?: string;
    workingDirectory?: string;
    executionMode?: string;
    output?: string;
    exitCode?: number;
    content?: string;
    rows?: number;
    cols?: number;
    processStatus?: string;
    isProcessRunning?: boolean;
    sessions?: unknown[];
  }>(_meta?.result, _meta);
  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
        <span className="font-medium text-xs">
          {isError ? t('toolResponse.closeFailed') : t('toolResponse.terminalClosed')}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: result?.success },
          { label: t('toolResponse.labels.window'), value: result?.windowId, mono: true },
          { label: t('toolResponse.labels.session'), value: result?.sessionId, mono: true },
          { label: t('toolResponse.labels.shell'), value: result?.shell },
          { label: t('toolResponse.labels.cwd'), value: result?.workingDirectory, mono: true },
          { label: t('toolResponse.labels.mode'), value: result?.executionMode },
          { label: t('toolResponse.labels.output'), value: result?.output, mono: true },
          { label: t('toolResponse.labels.exit'), value: result?.exitCode },
          { label: t('toolResponse.labels.content'), value: result?.content, mono: true },
          { label: t('toolResponse.labels.rows'), value: result?.rows },
          { label: t('toolResponse.labels.cols'), value: result?.cols },
          { label: t('toolResponse.labels.status'), value: result?.processStatus },
          { label: t('toolResponse.labels.running'), value: result?.isProcessRunning },
          { label: t('toolResponse.labels.sessions'), value: result?.sessions },
        ]}
      />
    </div>
  );
});
CloseTerminalResponse.displayName = 'CloseTerminalResponse';

// p1_terminal (action=list)
export const ViewTerminalResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const listSessions = !args.windowId;
  const result = extractTypedOutput<{
    success?: boolean;
    windowId?: string;
    sessionId?: string;
    shell?: string;
    workingDirectory?: string;
    executionMode?: string;
    output?: string;
    exitCode?: number;
    content?: string;
    rows?: number;
    cols?: number;
    processStatus?: string;
    isProcessRunning?: boolean;
    sessions?: unknown[];
  }>(_meta?.result, _meta);
  const sessionCount = Array.isArray(result?.sessions)
    ? result.sessions.length
    : ((_meta?.sessionCount as number) ?? 0);
  const outputPreview =
    result?.output ??
    (typeof _meta?.terminal === 'object'
      ? (((_meta.terminal as Record<string, unknown>).lastOutputPreview as string) ?? null)
      : null);
  const hasOutput = typeof outputPreview === 'string' && outputPreview.length > 0;
  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={12} /> : <Eye size={12} />}
        <span className="font-medium text-xs">
          {isError
            ? t('toolResponse.listFailed')
            : listSessions
              ? t('toolResponse.sessionCount', { count: sessionCount })
              : t('toolResponse.terminalSnapshot')}
        </span>
      </div>
      {hasOutput && (
        <pre className="px-2 py-1.5 rounded bg-slate-900 border border-slate-700/60 text-[10px] text-slate-300 font-mono overflow-x-auto max-h-[120px]">
          {(outputPreview?.length || 0) > 1000
            ? outputPreview?.slice(0, 1000) + '\n...'
            : outputPreview}
        </pre>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: result?.success },
          { label: t('toolResponse.labels.window'), value: result?.windowId, mono: true },
          { label: t('toolResponse.labels.session'), value: result?.sessionId, mono: true },
          { label: t('toolResponse.labels.shell'), value: result?.shell },
          { label: t('toolResponse.labels.cwd'), value: result?.workingDirectory, mono: true },
          { label: t('toolResponse.labels.mode'), value: result?.executionMode },
          { label: t('toolResponse.labels.exit'), value: result?.exitCode },
          { label: t('toolResponse.labels.content'), value: result?.content, mono: true },
          { label: t('toolResponse.labels.rows'), value: result?.rows },
          { label: t('toolResponse.labels.cols'), value: result?.cols },
          { label: t('toolResponse.labels.status'), value: result?.processStatus },
          { label: t('toolResponse.labels.running'), value: result?.isProcessRunning },
          { label: t('toolResponse.labels.sessions'), value: result?.sessions },
        ]}
      />
    </div>
  );
});
ViewTerminalResponse.displayName = 'ViewTerminalResponse';
