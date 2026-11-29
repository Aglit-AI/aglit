import { useTypedTranslation } from '@/i18n';

import { memo, type ReactNode } from 'react';

import { SquareCheck, SquareX } from 'lucide-react';

import { ExpandableText } from '../../../../shared/ExpandableText';
import { isManualTodoProofImage } from '../../../shared/todoActions';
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
  const proofAssetUri = typedResult?.proof?.assetUri ?? readTrimmedString(argsProof?.assetUri);
  const hasPlayableProof = /\.(?:mp4|m4v|mov|webm|ogv|aac|flac|m4a|mp3|oga|ogg|wav)(?:[?#]|$)/i.test(proofAssetUri ?? '');
  const showSourcePreview = Boolean(proofPreview && (!proofImageAssetUri || hasPlayableProof));
  const proofLabel =
    toUserFacingProofLabel(typedResult?.proof?.displayName) ||
    toUserFacingProofLabel(typedResult?.proof?.caption) ||
    toUserFacingProofLabel(argsProof?.caption);
  const todoLabel = content;

  if (success) {
    const Icon = isCancelled ? SquareX : SquareCheck;
    const changeLabel = isCancelled ? 'Cancelled checklist item' : 'Checked off checklist item';
    const cancelledReason = typedResult?.cancelledReason || readTrimmedString(args.cancelledReason);
    return (
      <section aria-label={changeLabel} className="min-w-0 space-y-1 rounded border tool-preview-border tool-preview-raised px-2 py-1.5 text-[10px] leading-[14px] tool-preview-text">
        <div className="flex min-w-0 items-start gap-1.5">
          <Icon size={12} aria-hidden className={`mt-0.5 shrink-0 ${isCancelled ? 'tool-preview-text-danger' : 'tool-preview-text-success'}`} />
          <div className="min-w-0 flex-1">
            <p className={`text-[9px] font-semibold ${isCancelled ? 'tool-preview-text-danger' : 'tool-preview-text-success'}`}>
              {isCancelled ? 'Cancelled' : 'Checked off'}
            </p>
            <ExpandableText
              text={todoLabel || t(isCancelled ? 'toolResponse.todoCancelled' : 'toolResponse.todoCompleted')}
              title={isCancelled ? 'To-do cancellation' : 'To-do completion'}
              image={proofImageAssetUri ? {
                src: proofImageAssetUri,
                alt: 'To-do proof',
                previewOnly: showSourcePreview,
                containThumbnail: isManualTodoProofImage(proofImageAssetUri),
              } : undefined}
            >
              {showSourcePreview ? <div className="mt-4 min-w-0 overflow-hidden rounded-md border border-border">{proofPreview}</div> : null}
            </ExpandableText>
            {[completionSummary, cancelledReason ? `Reason: ${cancelledReason}` : undefined, proofLabel]
              .filter((value): value is string => Boolean(value))
              .map((value, index) => (
                <ExpandableText key={index} text={value} title={isCancelled ? 'To-do cancellation' : 'To-do completion'}
                  className="mt-0.5 text-[9px] leading-[13px] tool-preview-secondary" />
              ))}
          </div>
        </div>
      </section>
    );
  }

  return <div role="alert" className="flex items-center gap-1.5 text-[10px] tool-preview-text-danger"><SquareX size={12} aria-hidden />{t('toolResponse.failedToUpdateTodo')}</div>;
});
MarkTodoDoneResponse.displayName = 'MarkTodoDoneResponse';
