import { useTypedTranslation } from '@/i18n';

// Terminal response components
import { memo } from 'react';

import { CheckCircle2, Eye, XCircle } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput, normalizeTerminalOutput } from '../../shared';

export { OpenTerminalResponse } from './OpenTerminalResponse';
export { TerminalTypeResponse } from './TerminalTypeResponse';

// p1_terminal (action=close)
export const CloseTerminalResponse = memo(({ isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  return (
    <div className="flex items-center gap-1.5">
      {isError ? (
        <XCircle size={12} className="text-rose-300" />
      ) : (
        <CheckCircle2 size={12} className="text-emerald-300" />
      )}
      <span className={`font-medium text-[11px] ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? t('toolResponse.closeFailed') : t('toolResponse.terminalClosed')}
      </span>
    </div>
  );
});
CloseTerminalResponse.displayName = 'CloseTerminalResponse';

// p1_terminal (action=list)
export const ViewTerminalResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const listSessions = !args.windowId;
  const result = extractTypedOutput<{
    output?: string;
    content?: string;
    sessions?: unknown[];
  }>(_meta?.result, _meta);
  const sessionCount = Array.isArray(result?.sessions)
    ? result.sessions.length
    : ((_meta?.sessionCount as number) ?? 0);
  // Try multiple sources for the terminal content
  const outputPreview =
    result?.content ??
    result?.output ??
    (typeof _meta?.terminal === 'object'
      ? (((_meta.terminal as Record<string, unknown>).lastOutputPreview as string) ??
        ((_meta.terminal as Record<string, unknown>).content as string) ??
        null)
      : null) ??
    (_meta?.content as string) ??
    null;
  const normalizedOutputPreview =
    typeof outputPreview === 'string' ? normalizeTerminalOutput(outputPreview) : null;
  const hasOutput =
    typeof normalizedOutputPreview === 'string' && normalizedOutputPreview.length > 0;

  return (
    <div className="space-y-1">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Eye size={12} />}
        <span className="font-medium text-[11px]">
          {isError
            ? t('toolResponse.listFailed')
            : listSessions
              ? t('toolResponse.sessionCount', { count: sessionCount })
              : t('toolResponse.terminalSnapshot')}
        </span>
      </div>
      {hasOutput && (
        <pre className="px-2 py-1 rounded bg-slate-900 border border-slate-700/60 text-[10px] text-slate-300 font-mono overflow-x-auto max-h-[120px]">
          {normalizedOutputPreview.length > 800
            ? normalizedOutputPreview.slice(0, 800) + '\n...'
            : normalizedOutputPreview}
        </pre>
      )}
    </div>
  );
});
ViewTerminalResponse.displayName = 'ViewTerminalResponse';
