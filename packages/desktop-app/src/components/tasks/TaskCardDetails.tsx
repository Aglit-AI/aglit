import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { sanitizeTaskPresentationText } from './taskPresentation';

/** Show the persisted task description, never a monitor or generated chat preview. */
export function TaskCardDetails({ summary }: { summary: P1ChatConversationSummary }) {
  const context = summary.sessionContext as { task?: { description?: unknown } } | undefined;
  const description = sanitizeTaskPresentationText(context?.task?.description);
  if (
    !description ||
    description.toLowerCase() === sanitizeTaskPresentationText(summary.title).toLowerCase()
  ) {
    return null;
  }
  return (
    <p
      className="mt-1 line-clamp-2 break-words text-xs font-normal leading-5 text-neutral-500"
      title={description}
    >
      {description}
    </p>
  );
}
