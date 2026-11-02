import { memo } from 'react';
import { Camera } from 'lucide-react';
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
  ) : (
    <div className="flex h-36 items-center justify-center rounded bg-neutral-100 text-neutral-400"
      role="img" aria-label={showResponse ? 'No prompt screenshot available' : 'Waiting for prompt screenshot'}>
      <Camera size={20} aria-hidden />
    </div>
  );
});
