import { LoadState } from '../shared/LoadState';

export function RemoteChatLoadingState({
  onRetry,
  unavailable = false,
  message,
}: {
  onRetry: () => void;
  unavailable?: boolean;
  /** A specific reason, e.g. where a handed-off task is and how to reach it. */
  message?: string;
}) {
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col bg-white" aria-busy={!unavailable}>
      <LoadState
        what="chat-pane"
        error={unavailable ? message ?? 'Chat unavailable. Check your connection and team access, then try again.' : undefined}
        onRetry={onRetry}
        retryLabel="Retry loading chat"
        className="flex flex-col items-center gap-3 px-6 py-8 text-center"
      />
    </div>
  );
}
