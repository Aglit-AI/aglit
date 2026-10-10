import { useEffect, useState } from 'react';

import { Loader2 } from 'lucide-react';

export function RemoteChatLoadingState({
  onRetry,
  unavailable = false,
}: {
  onRetry: () => void;
  unavailable?: boolean;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (unavailable) return;
    const timer = setTimeout(() => setSlow(true), 8_000);
    return () => clearTimeout(timer);
  }, [unavailable]);

  return (
    <div className="flex h-full min-h-[320px] w-full flex-1 flex-col bg-white px-6 py-8">
      <div className="flex flex-1 flex-col items-center justify-center gap-5 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-neutral-100">
          <Loader2
            className={`h-7 w-7 text-neutral-500 ${unavailable ? '' : 'motion-safe:animate-spin'}`}
            aria-hidden="true"
          />
        </div>
        <div
          role={unavailable ? 'alert' : 'status'}
          aria-live="polite"
          className="max-w-[280px] space-y-2"
        >
          <h1 className="text-lg font-semibold tracking-tight text-neutral-950">
            {unavailable ? 'Chat unavailable' : 'Opening your chat'}
          </h1>
          <p className="text-sm leading-6 text-neutral-500">
            {unavailable
              ? 'Check your connection and team access, then try again.'
              : slow
                ? 'The connection is taking longer than usual. You can try again.'
                : 'Connecting securely and loading your conversation.'}
          </p>
        </div>
        {slow || unavailable ? (
          <button
            type="button"
            onClick={onRetry}
            className="min-h-11 rounded-full bg-neutral-950 px-6 py-2.5 text-sm font-medium text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
          >
            Retry loading chat
          </button>
        ) : null}
      </div>
      {!unavailable ? (
        <div
          aria-hidden="true"
          className="mx-auto mt-8 w-full max-w-sm space-y-3 opacity-60 motion-safe:animate-pulse"
        >
          <div className="h-12 w-2/3 rounded-2xl bg-neutral-100" />
          <div className="ml-auto h-10 w-1/2 rounded-2xl bg-neutral-100" />
          <div className="mt-6 h-12 w-full rounded-full border border-neutral-100 bg-neutral-50" />
        </div>
      ) : null}
    </div>
  );
}
