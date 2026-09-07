import { memo, useEffect, useState } from 'react';

import { ToolLiveStreamPreview } from '../../../live-stream/ToolLiveStreamPreview';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_system_wait - shows the wait duration */
export const WaitRequest = memo(({ args }: ToolRequestProps) => {
  const streamId = typeof args.stream_id === 'string' ? args.stream_id.trim() : '';
  const seconds =
    typeof args.seconds === 'number' && Number.isFinite(args.seconds) && args.seconds > 0
      ? Math.ceil(args.seconds)
      : 5;
  const [remaining, setRemaining] = useState(seconds);

  useEffect(() => {
    setRemaining(seconds);
    const interval = window.setInterval(() => {
      setRemaining(current => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [seconds]);

  if (streamId) {
    return (
      <div className="relative">
        <ToolLiveStreamPreview
          title="Waiting for live updates"
          streamId={streamId}
          preferLiveStreamFrames
          hideHeader
          maxHeight="120px"
          emptyLabel="Waiting for the first live update…"
        />
        <div className="pointer-events-none absolute bottom-2 left-2 rounded-full border border-white/20 bg-black/75 px-2 py-1 text-[10px] font-medium text-white shadow-sm backdrop-blur-sm">
          {remaining > 0 ? `Waiting · ${remaining}s` : 'Continuing…'}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-[120px] flex-col items-center justify-center gap-2 text-center text-neutral-900">
      <div className="text-2xl font-semibold tabular-nums">{remaining}s</div>
      <div className="text-xs font-medium">Continuing automatically</div>
      <div className="h-1 w-36 overflow-hidden rounded-full bg-neutral-200">
        <div
          className="h-full rounded-full bg-neutral-900 transition-[width] duration-1000 ease-linear"
          style={{ width: `${Math.max(0, Math.min(1, remaining / seconds)) * 100}%` }}
        />
      </div>
      <div className="text-[10px] text-neutral-500">
        Want a different approach? Send a follow-up.
      </div>
    </div>
  );
});
WaitRequest.displayName = 'WaitRequest';
