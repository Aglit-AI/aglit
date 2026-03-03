import { useTypedTranslation } from '@/i18n';

import { useMemo } from 'react';

interface TerminalPreviewProps {
  commands: string[];
  loading: boolean;
  emptyMessage: string;
}

export const TerminalPreview = ({ commands, loading, emptyMessage }: TerminalPreviewProps) => {
  const { t } = useTypedTranslation();
  const content = useMemo(() => {
    if (!commands.length) {
      return '';
    }
    return commands.join('\n');
  }, [commands]);

  if (!commands.length) {
    return (
      <div className="rounded-xl border border-slate-700/70 bg-slate-950/80 px-3 py-3 text-xs text-slate-300">
        {loading ? t('agents.connectors.common.resolvingCliPaths') : emptyMessage}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-700/70 bg-slate-950/80 px-3 py-3 font-mono text-xs text-slate-100 whitespace-pre-wrap break-words">
      {content}
    </div>
  );
};
