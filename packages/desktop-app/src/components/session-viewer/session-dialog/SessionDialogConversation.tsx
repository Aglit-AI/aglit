import { CirclePause, CirclePlay, RefreshCcw } from 'lucide-react';

import type { SessionConversation, SessionPausedAction } from '@aglit-ai/types';

type SessionDialogConversationProps = {
  messages: SessionConversation['messages'];
  streamingOutput: string;
  examplePhrases: string[];
  showExamplePhrases: boolean;
  onExamplePhraseClick: (phrase: string) => void;
  errorBanner: string | null;
  pendingToolApproval: SessionPausedAction | null;
  approvalToolName: string;
  onApproveTool: (toolExecutionId: string) => void;
  onRejectTool: (toolExecutionId: string) => void;
};

export function SessionDialogConversation({
  messages,
  streamingOutput,
  examplePhrases,
  showExamplePhrases,
  onExamplePhraseClick,
  errorBanner,
  pendingToolApproval,
  approvalToolName,
  onApproveTool,
  onRejectTool,
}: SessionDialogConversationProps) {
  return (
    <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
      {errorBanner ? (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm text-red-200">
          {errorBanner}
        </div>
      ) : null}

      {pendingToolApproval ? (
        <SessionToolApprovalCard
          approval={pendingToolApproval}
          approvalToolName={approvalToolName}
          onApprove={onApproveTool}
          onReject={onRejectTool}
        />
      ) : null}

      {messages.map((message, index) => (
        <SessionMessageCard
          key={`${message.timestamp?.toString() ?? index}-${message.role}-${index}`}
          message={message}
        />
      ))}

      {streamingOutput ? (
        <div className="rounded-2xl border border-slate-700/70 bg-slate-800/50 p-4 text-sm text-slate-100 shadow">
          <div className="mb-1 flex items-center gap-2 text-xs uppercase tracking-wide text-slate-400">
            <RefreshCcw className="h-3 w-3 animate-spin" />
            Streaming
          </div>
          <pre className="whitespace-pre-wrap text-slate-100">{streamingOutput}</pre>
        </div>
      ) : null}

      {showExamplePhrases ? (
        <div className="rounded-2xl border border-slate-700/60 bg-slate-900/60 p-4">
          <h3 className="text-sm font-semibold text-slate-100">Try asking…</h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {examplePhrases.slice(0, 6).map(phrase => (
              <button
                key={phrase}
                type="button"
                onClick={() => onExamplePhraseClick(phrase)}
                className="rounded-full border border-slate-700 px-3 py-1 text-xs text-slate-200 transition hover:border-slate-500 hover:bg-slate-800/60"
              >
                {phrase}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SessionToolApprovalCard({
  approval,
  approvalToolName,
  onApprove,
  onReject,
}: {
  approval: SessionPausedAction;
  approvalToolName: string;
  onApprove: (toolExecutionId: string) => void;
  onReject: (toolExecutionId: string) => void;
}) {
  return (
    <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-100">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold">{approvalToolName}</h3>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onReject(approval.id)}
            className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 px-3 py-1 text-xs uppercase tracking-wide text-amber-200 transition hover:bg-amber-500/10"
          >
            <CirclePause className="h-3 w-3" />
            Reject
          </button>
          <button
            type="button"
            onClick={() => onApprove(approval.id)}
            className="inline-flex items-center gap-1 rounded-full border border-emerald-400/50 px-3 py-1 text-xs uppercase tracking-wide text-emerald-200 transition hover:bg-emerald-500/10"
          >
            <CirclePlay className="h-3 w-3" />
            Approve
          </button>
        </div>
      </div>
      <p className="mt-2 text-xs text-amber-200/80">
        {approval.tool?.name || 'Tool'} is awaiting your approval.
      </p>
    </div>
  );
}

function SessionMessageCard({
  message,
}: {
  message: SessionConversation['messages'][number];
}) {
  const roleLabel =
    message.role === 'assistant' ? 'Assistant' : message.role === 'system' ? 'System' : 'You';

  const body =
    typeof message.content === 'string'
      ? message.content
      : JSON.stringify(message.content, null, 2);

  return (
    <div
      className={`rounded-2xl border border-slate-800/60 px-4 py-3 text-sm leading-6 shadow ${
        message.role === 'assistant'
          ? 'bg-slate-800/40 text-slate-100'
          : 'bg-slate-900/70 text-slate-300'
      }`}
    >
      <div className="mb-1 text-xs uppercase tracking-wide text-slate-500">{roleLabel}</div>
      <div className="whitespace-pre-wrap break-words text-sm text-slate-100">{body}</div>
    </div>
  );
}
