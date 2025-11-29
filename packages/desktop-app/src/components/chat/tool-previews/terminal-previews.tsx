import { memo } from 'react';

import { Camera, Play, Terminal } from 'lucide-react';

import { CodePreview } from '../live-stream/CodePreview';

interface TerminalCommandPreviewProps {
  command?: string;
  reason?: string;
  output?: string;
  terminalId?: string;
}

export const TerminalCommandPreview = memo(({ command, output }: TerminalCommandPreviewProps) => (
  <div className="space-y-3">
    {command && (
      <CodePreview value={command} language="bash" textSize="sm" className="max-h-[300px]" />
    )}
    {output && (
      <div className="rounded-lg border border-slate-700/60 overflow-hidden">
        <div className="px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
          <span className="text-xs text-slate-400 uppercase tracking-wide">Output</span>
        </div>
        <CodePreview value={output} language="bash" textSize="xs" className="max-h-[300px]" />
      </div>
    )}
  </div>
));
TerminalCommandPreview.displayName = 'TerminalCommandPreview';

interface TerminalOpenPreviewProps {
  reason?: string;
  workingDirectory?: string;
  shell?: string;
}

export const TerminalOpenPreview = memo(
  ({ reason, workingDirectory, shell }: TerminalOpenPreviewProps) => (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-emerald-300">
        <Play size={16} />
        <span className="font-medium">Opening Terminal</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        {workingDirectory && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Directory:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {workingDirectory}
            </code>
          </div>
        )}
        {shell && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Shell:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {shell}
            </code>
          </div>
        )}
      </div>
    </div>
  )
);
TerminalOpenPreview.displayName = 'TerminalOpenPreview';

interface TerminalSnapshotPreviewProps {
  reason?: string;
  commandCount?: number;
  terminalId?: string;
}

export const TerminalSnapshotPreview = memo(
  ({ reason, commandCount, terminalId }: TerminalSnapshotPreviewProps) => (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-violet-300">
        <Camera size={16} />
        <span className="font-medium">Terminal Snapshot</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        {terminalId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Terminal:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {terminalId}
            </code>
          </div>
        )}
        {commandCount !== undefined && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Commands captured:</span>
            <span className="text-slate-300">{commandCount}</span>
          </div>
        )}
      </div>
    </div>
  )
);
TerminalSnapshotPreview.displayName = 'TerminalSnapshotPreview';
