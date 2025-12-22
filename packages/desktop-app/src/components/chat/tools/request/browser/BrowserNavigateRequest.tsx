import { memo } from 'react';

import { ExternalLink, Globe } from 'lucide-react';

import { ToolRequestProps } from '../../shared';
import { KeyValueGrid } from '../../browserPreviewUtils';

/** Request preview for p1_browser_session (operation=navigate) */
export const BrowserNavigateRequest = memo(({ args }: ToolRequestProps) => {
  const {
    operation,
    url,
    windowId,
    browserType,
    displayNumber,
    initialCookies,
    pauseOnStart,
    pauseOnExceptions,
  } = args as Record<string, unknown>;
  const reason = args.reason || args.x_aglit_ai_tool_reason;
  const resolvedUrl = typeof url === 'string' ? url : '';

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-blue-300">
        <Globe size={16} />
        <span className="font-medium">Navigate to URL</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3">
        <div className="flex items-center gap-2">
          <ExternalLink size={14} className="text-blue-400 shrink-0" />
          <a
            href={resolvedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-mono text-blue-200 hover:text-blue-100 underline break-all"
          >
            {resolvedUrl}
          </a>
        </div>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Operation', value: operation },
          { label: 'Window', value: windowId, mono: true },
          { label: 'Browser', value: browserType },
          { label: 'Display', value: displayNumber },
          { label: 'Cookies', value: initialCookies },
          { label: 'Pause Start', value: pauseOnStart },
          { label: 'Pause Errors', value: pauseOnExceptions },
        ]}
      />
    </div>
  );
});
BrowserNavigateRequest.displayName = 'BrowserNavigateRequest';
