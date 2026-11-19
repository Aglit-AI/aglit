import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { ExpandableText } from '../shared/ExpandableText';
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
    <ExpandableText
      text={description}
      title="Task description"
      className="mt-1 text-xs font-normal leading-5 text-neutral-500"
    />
  );
}
