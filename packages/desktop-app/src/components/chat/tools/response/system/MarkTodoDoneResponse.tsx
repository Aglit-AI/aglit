import { resolveSessionAssetSrc, SecureImage } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle2, FileText, XCircle } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Actual tool output format from mark-todo-done.ts */
interface MarkTodoDoneToolOutput {
  todoId: string;
  content: string;
  status: string;
  // For completed items
  proof?: {
    id: string;
    toolName: string;
    displayName?: string;
    framePath?: string;
  };
  // For cancelled items
  cancelledType?: string;
  cancelledReason?: string;
}

/** Response preview for p1_todo action=mark_done - shows success/failure */
export const MarkTodoDoneResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta.result (first-party tools nest data here)
  const typedResult = extractTypedOutput<MarkTodoDoneToolOutput>(result, _meta);

  const success = !isError && typedResult !== null;
  const todoId = typedResult?.todoId || args.todoId || '';
  const content = typedResult?.content;
  const status = typedResult?.status || (args.cancelledType ? 'cancelled' : 'completed');
  const isCancelled = status === 'cancelled' || typedResult?.cancelledType !== undefined;
  const proofFrameUrl = typedResult?.proof?.framePath
    ? resolveSessionAssetSrc([typedResult.proof.framePath])
    : null;

  return (
    <div className="space-y-1.5 text-black">
      <div className="flex items-center gap-1.5 text-black">
        {success ? (
          isCancelled ? (
            <XCircle size={12} />
          ) : (
            <CheckCircle2 size={12} />
          )
        ) : (
          <XCircle size={12} />
        )}
        <span className="font-medium text-xs">
          {success
            ? isCancelled
              ? t('toolResponse.todoCancelled')
              : t('toolResponse.todoCompleted')
            : t('toolResponse.failedToUpdateTodo')}
        </span>
      </div>
      <div className="space-y-1 rounded border border-black/10 bg-white/55 px-2 py-1.5">
        {content ? <div className="text-[10px] text-black">{content}</div> : null}
        {typedResult?.proof ? (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] text-black/65">
              <FileText size={11} />
              <span>{typedResult.proof.displayName || typedResult.proof.toolName}</span>
            </div>
            {proofFrameUrl ? (
              <div className="overflow-hidden rounded border border-black/10 bg-white/70">
                <SecureImage
                  src={proofFrameUrl}
                  alt="Todo completion proof"
                  className="max-h-32 w-full object-contain"
                  loading="lazy"
                />
              </div>
            ) : null}
          </div>
        ) : null}
        <div className="flex items-center gap-1.5 text-[10px] text-black/55">
          <span>{t('toolResponse.id')}:</span>
          <code className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[9px] text-black/65">
            {todoId}
          </code>
          <span className="ml-auto text-[10px] text-black/65">{status}</span>
        </div>
      </div>
    </div>
  );
});
MarkTodoDoneResponse.displayName = 'MarkTodoDoneResponse';
