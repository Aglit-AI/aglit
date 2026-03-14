import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps, normalizeTerminalOutput } from '../../shared';

/** Request preview for p1_terminal (action=type) - shows the command being sent */
export const TerminalTypeRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const command = args.text;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;

  const normalizedCommand = useMemo(
    () => (command ? normalizeTerminalOutput(command) : undefined),
    [command]
  );

  return (
    <div className="space-y-1">
      <RequestHeader title={t('toolRequest.executeCommand')} reason={reason} />
      {normalizedCommand && (
        <CodePreview
          value={`$ ${normalizedCommand}`}
          language="bash"
          textSize="xs"
          className="max-h-[120px] rounded border border-slate-700/60"
        />
      )}
    </div>
  );
});
TerminalTypeRequest.displayName = 'TerminalTypeRequest';
