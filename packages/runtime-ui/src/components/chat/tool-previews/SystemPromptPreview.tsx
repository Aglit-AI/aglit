import { memo } from 'react';
import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import { extractTypedOutput, extractToolFramePath } from '../tools/shared';

/** The inspection's exact native window image is the preview. */
export const SystemPromptPreview = memo(function SystemPromptPreview({
  result, metadata, showResponse,
}: {
  result: unknown;
  metadata?: Record<string, unknown>;
  showResponse: boolean;
}) {
  const output = showResponse ? extractTypedOutput<{ screenshotPath?: string; status?: string }>(result, metadata) : null;
  const frame = showResponse ? output?.screenshotPath || extractToolFramePath(metadata) : undefined;
  return frame ? (
    <ExpandableSecureImage src={frame} alt="Inspected system prompt" dialogTitle="Inspected system prompt"
      className="h-36 w-full rounded bg-neutral-100 object-contain" />
  ) : null;
});
