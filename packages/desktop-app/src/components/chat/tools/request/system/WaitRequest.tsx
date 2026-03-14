import { memo } from 'react';

import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_system_wait - shows the wait duration */
export const WaitRequest = memo(({ args }: ToolRequestProps) => {
  const seconds = (args.seconds as number) || 5;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;

  return (
    <div className="space-y-1.5">
      <RequestHeader
        title={`Wait ${seconds} second${seconds !== 1 ? 's' : ''}`}
        reason={reason}
      />
    </div>
  );
});
WaitRequest.displayName = 'WaitRequest';
