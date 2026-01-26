import { memo } from 'react';

import { Clock } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_system_wait - shows the wait duration */
export const WaitRequest = memo(({ args }: ToolRequestProps) => {
  const seconds = (args.seconds as number) || 5;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-amber-300">
        <Clock size={12} />
        <span className="font-medium text-xs">
          Wait {seconds} second{seconds !== 1 ? 's' : ''}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-400 italic">{reason}</div>}
    </div>
  );
});
WaitRequest.displayName = 'WaitRequest';
