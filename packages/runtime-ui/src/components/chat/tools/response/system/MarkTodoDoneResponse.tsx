import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo, type ReactNode } from 'react';

import { CheckCircle2, XCircle } from 'lucide-react';

import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

const IMAGE_PROOF_EXTENSION_PATTERN =
  /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp)(?:[?#]|$)/i;
const INTERNAL_PROOF_LABEL_PATTERN =
  /^(?:tool:\s*)?(?:image|visual|video|audio|media)(?:\s+proof)?$|^p1_[a-z0-9_]+$|^media_proof$|^screenshot$|^proof$/i;

const readTrimmedString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const toUserFacingProofLabel = (value: unknown): string | undefined => {
  const label = readTrimmedString(value);
  if (!label || INTERNAL_PROOF_LABEL_PATTERN.test(label) || /^tool:\s+/i.test(label)) {
    return undefined;
  }
  return label;
};

const resolveProofPreviewUri = (proof: Record<string, unknown> | null): string | undefined => {
  if (!proof) return undefined;
  const assetUri = readTrimmedString(proof.assetUri);
  if (assetUri && IMAGE_PROOF_EXTENSION_PATTERN.test(assetUri)) return assetUri;
  const imageAssetUri =
    readTrimmedString(proof.imageAssetUri) ?? readTrimmedString(proof.framePath);
  if (imageAssetUri) return imageAssetUri;
  return readTrimmedString(proof.thumbnailAssetUri);
};

/** Actual tool output format from mark-todo-done.ts */
interface MarkTodoDoneToolOutput {
  success?: boolean;
  error?: unknown;
  todoId: string;
  content: string;
  status: string;
  completionSummary?: string;
  // For completed items
  proof?: {
    id?: string;
    toolName?: string;
    displayName?: string;
    caption?: string;
    assetUri?: string;
    thumbnailAssetUri?: string;
    imageAssetUri?: string;
    framePath?: string;
  };
  // For cancelled items
  cancelledType?: string;
  cancelledReason?: string;
}

/** Response preview for p1_todo action=mark_done - shows success/failure */
export const MarkTodoDoneResponse = memo(({ args, result, isError, _meta, proofPreview }: ToolResponseProps & { proofPreview?: ReactNode }) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta.result (first-party tools nest data here)
  const typedResult = extractTypedOutput<MarkTodoDoneToolOutput>(result, _meta);

  const resultIsError = Boolean(result && typeof result === 'object' && (result as { isError?: boolean }).isError);
  const success = !isError && !resultIsError && typedResult?.success !== false && !typedResult?.error;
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
    resolveProofPreviewUri(
      typedResult?.proof ? (typedResult.proof as Record<string, unknown>) : null
    ) ?? resolveProofPreviewUri(argsProof);
  const proofFrameUrl = proofImageAssetUri ? resolveSessionAssetSrc([proofImageAssetUri]) : null;
  const proofLabel =
    toUserFacingProofLabel(typedResult?.proof?.displayName) ||
    toUserFacingProofLabel(typedResult?.proof?.caption) ||
    toUserFacingProofLabel(argsProof?.caption);
  const todoLabel = content;

  return (
    <ScreenshotPreview
      screenshotUrl={success && !proofPreview ? proofFrameUrl ?? undefined : undefined}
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
    >
      {!success ? <div role="alert" className="text-[10px] text-rose-700">{t('toolResponse.failedToUpdateTodo')}</div> : null}
      {success && proofPreview ? <div className="min-w-0 overflow-hidden rounded-md border border-border">{proofPreview}</div> : null}
      {success && (todoLabel || completionSummary || proofLabel) ? (
        <div className="space-y-1 rounded-md border border-border bg-muted/40 px-2 py-1.5 text-[10px] text-foreground">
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
      ) : undefined}
    </ScreenshotPreview>
  );
});
MarkTodoDoneResponse.displayName = 'MarkTodoDoneResponse';
