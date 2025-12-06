import { memo, useMemo } from 'react';

import { Camera } from 'lucide-react';

import { CodePreview } from '../live-stream/CodePreview';

interface TerminalCommandPreviewProps {
  command?: string;
  output?: string;
  terminalId?: string;
}

// Helper to normalize terminal output by converting carriage returns to newlines
const normalizeTerminalOutput = (output: string): string => {
  let normalized = output;

  // First handle escaped sequences (literal strings like "\r" and "\n")
  // Replace escaped \r\n with actual newline
  normalized = normalized.replace(/\\r\\n/g, '\n');
  // Replace escaped \n with actual newline
  normalized = normalized.replace(/\\n/g, '\n');
  // Replace escaped \r with actual newline
  normalized = normalized.replace(/\\r/g, '\n');
  // Replace escaped \t with actual tab
  normalized = normalized.replace(/\\t/g, '\t');

  // Then handle actual control characters
  // Replace actual \r\n with \n (Windows line endings)
  normalized = normalized.replace(/\r\n/g, '\n');
  // Replace standalone actual \r with \n (carriage returns)
  normalized = normalized.replace(/\r/g, '\n');

  return normalized;
};

export const TerminalCommandPreview = memo(
  ({ command, output, terminalId }: TerminalCommandPreviewProps) => {
    const normalizedCommand = useMemo(
      () => (command ? normalizeTerminalOutput(command) : undefined),
      [command]
    );

    const normalizedOutput = useMemo(
      () => (output ? normalizeTerminalOutput(output) : undefined),
      [output]
    );

    return (
      <div className="space-y-3">
        {terminalId && (
          <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
            <div className="flex items-center gap-2">
              <span className="text-slate-500">Terminal:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 font-mono text-[11px]">
                {terminalId}
              </code>
            </div>
          </div>
        )}
        {normalizedCommand && (
          <CodePreview
            value={normalizedCommand}
            language="bash"
            textSize="sm"
            className="max-h-[300px]"
          />
        )}
        {normalizedOutput && (
          <div className="rounded-lg border border-slate-700/60 overflow-hidden">
            <div className="px-3 py-2 bg-slate-900/80 border-b border-slate-700/60">
              <span className="text-xs text-slate-400 uppercase tracking-wide">Output</span>
            </div>
            <CodePreview
              value={normalizedOutput}
              language="bash"
              textSize="xs"
              className="max-h-[300px]"
            />
          </div>
        )}
      </div>
    );
  }
);
TerminalCommandPreview.displayName = 'TerminalCommandPreview';

interface TerminalOpenPreviewProps {
  reason?: string;
  workingDirectory?: string;
  shell?: string;
}

export const TerminalOpenPreview = memo(
  ({ reason, workingDirectory, shell }: TerminalOpenPreviewProps) => {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-emerald-300">
          <span className="font-medium">Open Terminal</span>
        </div>
        {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
        {(workingDirectory || shell) && (
          <div className="space-y-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3">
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
        )}
      </div>
    );
  }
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
