import { memo, useMemo } from 'react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { ToolRequestProps, normalizeTerminalOutput } from '../../shared';

/** Request preview for p1_terminal (action=type) - shows the command being sent */
export const TerminalTypeRequest = memo(({ args }: ToolRequestProps) => {
  const command =
    (typeof args.text === 'string' && args.text.length > 0
      ? args.text
      : (args.command as string | undefined)) ?? undefined;
  const normalizedCommand = useMemo(
    () => (command ? normalizeTerminalOutput(command) : undefined),
    [command]
  );

  return (
    <div className="min-w-0">
      {normalizedCommand && (
        <CodePreview
          value={`$ ${normalizedCommand}`}
          language="bash"
          textSize="xs"
          className="max-h-[120px] rounded-lg"
        />
      )}
    </div>
  );
});
TerminalTypeRequest.displayName = 'TerminalTypeRequest';
