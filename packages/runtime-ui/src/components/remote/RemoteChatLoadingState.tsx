import { useEffect, useState } from 'react';

export function RemoteChatLoadingState({
  onRetry,
  unavailable = false,
}: {
  onRetry: () => void;
  unavailable?: boolean;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (unavailable) return;
    const timer = setTimeout(() => setSlow(true), 8_000);
    return () => clearTimeout(timer);
  }, [unavailable]);

  // Keep the chat area quiet during ordinary loading. Recovery appears only
  // when the connection is slow or has failed.
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col bg-white" aria-busy={!unavailable}>
      {slow || unavailable ? (
        <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
          <p role={unavailable ? 'alert' : 'status'} aria-live="polite" className="max-w-sm text-sm text-neutral-500">
            {unavailable
              ? 'Chat unavailable. Check your connection and team access, then try again.'
              : 'The connection is taking longer than usual. You can try again.'}
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="min-h-11 rounded-full bg-neutral-950 px-6 py-2.5 text-sm font-medium text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
          >
            Retry loading chat
          </button>
        </div>
      ) : null}
    </div>
  );
}
