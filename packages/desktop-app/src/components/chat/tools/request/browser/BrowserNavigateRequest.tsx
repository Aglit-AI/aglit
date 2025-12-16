import { memo } from 'react';

import { ExternalLink, Globe } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_browser_navigate - shows URL being navigated to */
export const BrowserNavigateRequest = memo(({ args }: ToolRequestProps) => {
  const url = args.url || '';
  const reason = args.reason || args.x_aglit_ai_tool_reason;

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
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-mono text-blue-200 hover:text-blue-100 underline break-all"
          >
            {url}
          </a>
        </div>
      </div>
    </div>
  );
});
BrowserNavigateRequest.displayName = 'BrowserNavigateRequest';
