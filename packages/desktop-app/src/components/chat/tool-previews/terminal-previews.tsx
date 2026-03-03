import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Camera } from 'lucide-react';

interface TerminalSnapshotPreviewProps {
  reason?: string;
  commandCount?: number;
  windowId?: string;
}

export const TerminalSnapshotPreview = memo(
  ({ reason, commandCount, windowId }: TerminalSnapshotPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-violet-300">
          <Camera size={16} />
          <span className="font-medium">{t('toolPreviews.terminal.snapshot')}</span>
        </div>
        {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {windowId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.terminal.terminalLabel')}</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                {windowId}
              </code>
            </div>
          )}
          {commandCount !== undefined && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">
                {t('toolPreviews.terminal.commandsCapturedLabel')}
              </span>
              <span className="text-slate-300">{commandCount}</span>
            </div>
          )}
        </div>
      </div>
    );
  }
);
TerminalSnapshotPreview.displayName = 'TerminalSnapshotPreview';
