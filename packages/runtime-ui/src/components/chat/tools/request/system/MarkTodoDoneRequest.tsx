import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle2, XCircle } from 'lucide-react';

import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { ToolRequestProps } from '../../shared';

const IMAGE_PROOF_EXTENSION_PATTERN =
  /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp)(?:[?#]|$)/i;

const readTrimmedString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const humanizeEnumValue = (value: string): string => {
  const words = value.replace(/[_-]+/g, ' ').trim();
  return words.length > 0 ? `${words[0].toUpperCase()}${words.slice(1)}` : value;
};

const resolveProofPreviewUri = (proof: Record<string, unknown> | null): string | undefined => {
  if (!proof) return undefined;
  const assetUri = readTrimmedString(proof.assetUri);
  if (assetUri && IMAGE_PROOF_EXTENSION_PATTERN.test(assetUri)) return assetUri;
  const imageAssetUri = readTrimmedString(proof.imageAssetUri);
  if (imageAssetUri) return imageAssetUri;
  return readTrimmedString(proof.thumbnailAssetUri);
};

/** Request preview for p1_todo action=mark_done */
export const MarkTodoDoneRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const cancelledType = readTrimmedString(args.cancelledType);
  const cancelledReason = readTrimmedString(args.cancelledReason);
  const notes = readTrimmedString(args.notes);
  const reason = readTrimmedString(args.x_aglit_ai_tool_reason);
  const completionSummary = readTrimmedString(args.completionSummary);
  const argsProof =
    args.proof && typeof args.proof === 'object' && !Array.isArray(args.proof)
      ? (args.proof as Record<string, unknown>)
      : null;
  const proofImageAssetUri = resolveProofPreviewUri(argsProof);
  const proofFrameUrl = proofImageAssetUri ? resolveSessionAssetSrc([proofImageAssetUri]) : null;
  const proofCaption = readTrimmedString(argsProof?.caption);

  const isCancelling = Boolean(cancelledType);
  const showCaption = Boolean(proofCaption && !proofFrameUrl);
  const actionSummary = isCancelling
    ? (cancelledReason ?? 'This todo will be cancelled.')
    : (completionSummary ?? reason ?? 'This todo will be marked complete.');
  const hasFallbackDetails = Boolean(actionSummary || cancelledType || notes || showCaption);

  return (
    <ScreenshotPreview
      screenshotUrl={proofFrameUrl ?? undefined}
      icon={isCancelling ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
      title={isCancelling ? t('chat.cancelTask') : t('chat.markTodoDone')}
      reason={reason}
    >
      {hasFallbackDetails ? (
        <div
          className="space-y-1 rounded-md border tool-preview-border tool-preview-raised px-2 py-1.5"
          data-testid="todo-completion-request-summary"
        >
          <div className="text-[10px] leading-relaxed tool-preview-text">{actionSummary}</div>
          {cancelledType ? (
            <div className="flex items-center gap-1.5 text-[10px]">
              <span className="tool-preview-secondary">{t('toolRequest.labels.cancelType')}:</span>
              <span className="text-[9px] tool-preview-text-danger">{humanizeEnumValue(cancelledType)}</span>
            </div>
          ) : null}
          {cancelledReason && cancelledReason !== actionSummary ? (
            <div className="flex items-start gap-1.5 text-[10px]">
              <span className="shrink-0 tool-preview-secondary">{t('toolRequest.labels.reason')}:</span>
              <span className="text-[9px] tool-preview-text-danger">{cancelledReason}</span>
            </div>
          ) : null}
          {notes ? (
            <div className="flex items-start gap-1.5 text-[10px]">
              <span className="shrink-0 tool-preview-secondary">{t('toolRequest.labels.notes')}:</span>
              <span className="text-[9px] tool-preview-text">{notes}</span>
            </div>
          ) : null}
          {showCaption ? (
            <div className="text-[10px] leading-relaxed tool-preview-text">{proofCaption}</div>
          ) : null}
        </div>
      ) : undefined}
    </ScreenshotPreview>
  );
});
MarkTodoDoneRequest.displayName = 'MarkTodoDoneRequest';
