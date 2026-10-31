import { memo } from 'react';

import { CheckCircle2, XCircle } from 'lucide-react';

import { TaskChatLink } from '../../../../tasks/TaskChatLink';
import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

const TaskIdLink = ({
  taskId,
  displayId,
  task,
}: {
  taskId?: string;
  displayId?: string;
  task: Record<string, unknown>;
}) => {
  if (!taskId || !displayId) {
    return null;
  }

  return (
    <TaskChatLink
      task={task}
      className="font-mono text-[10px] text-black/65 underline hover:text-black"
    >
      {displayId}
    </TaskChatLink>
  );
};

// p1_system set_chat_title (user-facing: Initialize Task)
export const InitializeTaskResponse = memo(
  ({ args, result, isError, _meta }: ToolResponseProps) => {
    const output = extractTypedOutput<{
      success?: boolean;
      title?: string;
      taskId?: string;
      ticketId?: string;
      chatTarget?: Record<string, unknown>;
    }>(_meta?.result ?? result, _meta);
    const title = output?.title || (typeof args.title === 'string' ? args.title.trim() : '');
    const taskId = output?.taskId;
    const displayId = output?.ticketId;

    return (
      <div className="space-y-1 text-black">
        <ToolPreviewHeader
          icon={isError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
          title={isError ? 'Task initialization failed' : 'Task initialized'}
          tone={isError ? 'error' : 'success'}
        />
        {title && (
          <div className="flex min-w-0 items-center gap-1.5 text-[10px] text-black/65">
            <span className="shrink-0 font-medium text-black/65">Task Title:</span>
            <span className="truncate text-black">{title}</span>
            {!isError && <TaskIdLink taskId={taskId} displayId={displayId} task={output ?? {}} />}
          </div>
        )}
        {!title && !isError ? (
          <TaskIdLink taskId={taskId} displayId={displayId} task={output ?? {}} />
        ) : null}
      </div>
    );
  }
);
InitializeTaskResponse.displayName = 'InitializeTaskResponse';
