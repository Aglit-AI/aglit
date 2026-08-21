import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle2, XCircle } from 'lucide-react';

import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Actual tool output format from mark-todo-done.ts */
interface MarkTodoDoneToolOutput {
  todoId: string;
  content: string;
  status: string;
  completionSummary?: string;
  // For completed items
  proof?: {
    id: string;
    toolName: string;
    displayName?: string;
    caption?: string;
    imageAssetUri?: string;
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

  const success = !isError;
  const content = typedResult?.content;
  const completionSummary =
    typedResult?.completionSummary ||
    (typeof args.completionSummary === 'string' ? args.completionSummary : undefined);
  const status = typedResult?.status || (args.cancelledType ? 'cancelled' : 'completed');
  const isCancelled = status === 'cancelled' || typedResult?.cancelledType !== undefined;
  const argsProof =
    args.proof && typeof args.proof === 'object' && !Array.isArray(args.proof)
      ? (args.proof as Record<string, unknown>)
      : null;
  const proofImageAssetUri =
    typedResult?.proof?.imageAssetUri ||
    typedResult?.proof?.framePath ||
    (typeof argsProof?.imageAssetUri === 'string' ? argsProof.imageAssetUri : undefined);
  const proofFrameUrl = proofImageAssetUri ? resolveSessionAssetSrc([proofImageAssetUri]) : null;
  const proofLabel =
    typedResult?.proof?.displayName ||
    typedResult?.proof?.caption ||
    (typeof argsProof?.caption === 'string' ? argsProof.caption : undefined) ||
    typedResult?.proof?.toolName;
  const todoLabel = content || (typeof args.todoId === 'string' ? args.todoId : undefined);

  return (
    <ScreenshotPreview
      screenshotUrl={proofFrameUrl ?? undefined}
      icon={
        success ? (
          isCancelled ? (
            <XCircle size={12} />
          ) : (
            <CheckCircle2 size={12} />
          )
        ) : (
          <XCircle size={12} />
        )
      }
      title={
        success
          ? isCancelled
            ? t('toolResponse.todoCancelled')
            : content
              ? `✓ ${content}`
              : t('toolResponse.todoCompleted')
          : t('toolResponse.failedToUpdateTodo')
      }
      description={
        todoLabel || completionSummary || proofLabel ? (
          <div className="space-y-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-[10px] text-emerald-900">
            {todoLabel ? (
              <div className="leading-relaxed">
                <span className="font-semibold">Todo:</span> {todoLabel}
              </div>
            ) : null}
            {completionSummary ? <div className="leading-relaxed">{completionSummary}</div> : null}
            {proofLabel ? (
              <div className="leading-relaxed">
                <span className="font-semibold">Proof:</span> {proofLabel}
              </div>
            ) : null}
          </div>
        ) : undefined
      }
    />
  );
});
MarkTodoDoneResponse.displayName = 'MarkTodoDoneResponse';
