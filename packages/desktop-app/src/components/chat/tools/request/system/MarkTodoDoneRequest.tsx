import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle2, XCircle } from 'lucide-react';

import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_todo action=mark_done */
export const MarkTodoDoneRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const todoId = args.todoId || '';
  const proofViaTool = args.proofViaTool as { toolName?: string; id?: string } | undefined;
  const cancelledType = args.cancelledType;
  const cancelledReason = args.cancelledReason;
  const notes = args.notes;
  const reason = args.x_aglit_ai_tool_reason;
  const argsProof =
    args.proof && typeof args.proof === 'object' && !Array.isArray(args.proof)
      ? (args.proof as Record<string, unknown>)
      : null;
  const proofImageAssetUri =
    typeof argsProof?.imageAssetUri === 'string' ? argsProof.imageAssetUri : undefined;
  const proofFrameUrl = proofImageAssetUri ? resolveSessionAssetSrc([proofImageAssetUri]) : null;
  const proofCaption = typeof argsProof?.caption === 'string' ? argsProof.caption : undefined;

  const isCancelling = Boolean(cancelledType);

  return (
    <ScreenshotPreview
      screenshotUrl={proofFrameUrl ?? undefined}
      icon={isCancelling ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
      title={isCancelling ? t('chat.cancelTask') : t('chat.markTodoDone')}
      reason={reason as string | undefined}
    >
      <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5 space-y-1">
        <div className="flex items-center gap-1.5 text-[10px]">
          <span className="text-slate-500">{t('toolRequest.labels.todoId')}:</span>
          <code className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-[9px]">
            {todoId}
          </code>
        </div>
        {args.toolExecutionId && (
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-slate-500">{t('toolRequest.labels.toolExecution')}:</span>
            <code className="px-1.5 py-0.5 rounded bg-slate-800 text-emerald-300 font-mono text-[9px]">
              {String(args.toolExecutionId)}
            </code>
          </div>
        )}
        {proofViaTool && !args.toolExecutionId && (
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-slate-500">{t('toolRequest.labels.proofTool')}:</span>
            <code className="px-1.5 py-0.5 rounded bg-slate-800 text-emerald-300 font-mono text-[9px]">
              {proofViaTool.toolName || proofViaTool.id || t('toolRequest.labels.toolExecution')}
            </code>
          </div>
        )}
        {cancelledType && (
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-slate-500">{t('toolRequest.labels.cancelType')}:</span>
            <code className="px-1.5 py-0.5 rounded bg-slate-800 text-rose-300 font-mono text-[9px]">
              {cancelledType}
            </code>
          </div>
        )}
        {cancelledReason && (
          <div className="flex items-start gap-1.5 text-[10px]">
            <span className="text-slate-500 shrink-0">{t('toolRequest.labels.reason')}:</span>
            <span className="text-rose-300/80 text-[9px]">{cancelledReason}</span>
          </div>
        )}
        {notes && (
          <div className="flex items-start gap-1.5 text-[10px]">
            <span className="text-slate-500 shrink-0">{t('toolRequest.labels.notes')}:</span>
            <span className="text-slate-300 text-[9px]">{notes}</span>
          </div>
        )}
        {proofCaption && (
          <div className="flex items-start gap-1.5 text-[10px]">
            <span className="text-slate-500 shrink-0">{t('toolRequest.labels.proofTool')}:</span>
            <span className="text-slate-300 text-[9px]">{proofCaption}</span>
          </div>
        )}
      </div>
    </ScreenshotPreview>
  );
});
MarkTodoDoneRequest.displayName = 'MarkTodoDoneRequest';
