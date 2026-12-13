import type { ToolExecutionRecord } from '@aglit-ai/types';
import { MessageCircle } from 'lucide-react';

import { TaskActivityCard } from '../../../shared/TaskActivityCard';
import { resolveToolPreviewMetadata } from '../../../utils/toolPreview';
import type { ToolResponseProps } from '../../shared';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const hasTaskMessageReceipt = (value: unknown): boolean => {
  const receipt = record(value);
  return ['senderName', 'destinationLabel', 'message'].every(
    key => typeof receipt[key] === 'string' && Boolean((receipt[key] as string).trim())
  );
};

export const isTaskMessage = (tool: ToolExecutionRecord): boolean =>
  hasTaskMessageReceipt(resolveToolPreviewMetadata(tool)?.taskMessage);

export function TaskMessagePreview({ _meta, isError, fallbackText }: ToolResponseProps & { fallbackText?: string }) {
  const receipt = record(_meta?.taskMessage);
  if (!hasTaskMessageReceipt(receipt)) {
    const text = fallbackText?.trim() || (typeof receipt.message === 'string' ? receipt.message.trim() : '');
    if (!text) return null;
    return (
      <TaskActivityCard icon={MessageCircle} navigation={null}>
        <span data-task-message-preview className="whitespace-pre-wrap">{text}</span>
      </TaskActivityCard>
    );
  }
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
