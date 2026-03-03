import { useTypedTranslation } from '@/i18n';

import { memo, useMemo } from 'react';

import { Terminal } from 'lucide-react';

import { CodePreview } from '../../../live-stream/CodePreview';
import { ToolRequestProps, normalizeTerminalOutput } from '../../shared';

/** Request preview for p1_terminal (action=type) - shows the command being sent */
export const TerminalTypeRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const command = args.text;

  const normalizedCommand = useMemo(
    () => (command ? normalizeTerminalOutput(command) : undefined),
    [command]
  );

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-amber-300">
        <Terminal size={12} />
        <span className="font-medium text-[11px]">{t('toolRequest.executeCommand')}</span>
      </div>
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
