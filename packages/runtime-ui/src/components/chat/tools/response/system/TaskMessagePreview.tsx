import type { ToolExecutionRecord } from '@aglit-ai/types';
import { MessageCircle } from 'lucide-react';

import { TaskActivityCard } from '../../../shared/TaskActivityCard';
import { resolveToolPreviewMetadata } from '../../../utils/toolPreview';
import type { ToolResponseProps } from '../../shared';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const isTaskMessage = (tool: ToolExecutionRecord): boolean => {
  const receipt = record(resolveToolPreviewMetadata(tool)?.taskMessage);
  return ['senderName', 'destinationLabel', 'message'].every(
    key => typeof receipt[key] === 'string' && Boolean((receipt[key] as string).trim())
  );
};

export function TaskMessagePreview({ _meta, isError }: ToolResponseProps) {
  const receipt = record(_meta?.taskMessage);
  return (
    <TaskActivityCard icon={MessageCircle} navigation={isError ? null : _meta?.navigation}>
      <span data-task-message-preview>
        {String(receipt.senderName ?? '')}
        {isError ? " couldn't message " : ' says to '}
        {String(receipt.destinationLabel ?? '')}:{' '}
        <span className="whitespace-pre-wrap">{String(receipt.message ?? '')}</span>
      </span>
    </TaskActivityCard>
  );
}
