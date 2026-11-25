import { LoadState } from '../shared/LoadState';

export function RemoteChatLoadingState({
  onRetry,
  unavailable = false,
}: {
  onRetry: () => void;
  unavailable?: boolean;
}) {
  // Keep the chat area quiet during ordinary loading. After the deadline, or when the
  // chat is unavailable, the reason and Retry appear in place (data-load-state="failed").
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col bg-white" aria-busy={!unavailable}>
      <LoadState
        what="chat-pane"
        label="Loading chat…"
        quiet
        error={unavailable ? 'Chat unavailable. Check your connection and team access, then try again.' : undefined}
        timeoutMessage="This chat has not loaded after 10 seconds. The computer may be busy or offline. Still trying."
        onRetry={onRetry}
        retryLabel="Retry loading chat"
        className="flex flex-col items-center gap-3 px-6 py-8 text-center"
      />
    </div>
  );
}
