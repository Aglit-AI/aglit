import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Terminal } from 'lucide-react';

import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';
import type { TerminalSessionPreviewItem } from './terminal-action-preview';

export {
  TerminalActionTimelinePreview,
  type TerminalSessionPreviewItem,
} from './terminal-action-preview';

export const TerminalSessionListPreview = memo(
  ({ sessions }: { sessions: TerminalSessionPreviewItem[] }) => {
    const { t } = useTypedTranslation();
    return (
      <div className="min-w-0 space-y-1.5 tool-preview-text">
        <ToolPreviewHeader
          icon={<Terminal size={12} />}
          title={t('toolResponse.sessionCount', { count: sessions.length })}
        />
        <div className="flex snap-x gap-2 overflow-x-auto pb-1">
          {sessions.map(session => (
            <div
              key={session.id}
              className="min-w-[148px] max-w-[220px] snap-start rounded-lg border tool-preview-border tool-preview-surface px-2.5 py-2"
            >
              <div
                className="truncate text-[11px] font-medium tool-preview-text"
                title={session.name}
              >
                {session.name}
              </div>
            </div>
          ))}
          {sessions.length === 0 ? (
            <div className="text-[10px] tool-preview-secondary">No terminal sessions</div>
          ) : null}
        </div>
      </div>
    );
  }
);
TerminalSessionListPreview.displayName = 'TerminalSessionListPreview';
