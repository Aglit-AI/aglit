import { memo } from 'react';

import { Terminal } from 'lucide-react';

import { stripTerminalFormatting } from '../live-stream/terminalTextUtils';

export interface TerminalSessionPreviewItem {
  id: string;
  name: string;
}

interface TerminalActionTimelinePreviewProps {
  action: string;
  command?: string | null;
  output?: string | null;
  outputUnchanged?: boolean;
  status?: string | null;
  isError?: boolean;
  isResponse: boolean;
  terminalLabel?: string | null;
  sessions?: TerminalSessionPreviewItem[];
}

const formatTerminalAction = (action: string): string => {
  switch (action) {
    case 'type':
    case 'run_command':
      return 'Run command';
    case 'open':
      return 'Open terminal';
    case 'close':
      return 'Close terminal';
    case 'list':
      return 'List terminal sessions';
    case 'snapshot':
      return 'Capture terminal output';
    default:
      return 'View terminal output';
  }
};

export const stripEchoedTerminalCommand = (output: string, command?: string | null): string => {
  const trimmedOutput = stripTerminalFormatting(output, true).trim();
  if (!command) return trimmedOutput;

  for (const echoedCommand of [`$ ${command}`, `> ${command}`, command]) {
    if (trimmedOutput === echoedCommand) return '';
    if (trimmedOutput.startsWith(`${echoedCommand}\n`)) {
      return trimmedOutput.slice(echoedCommand.length + 1).trimStart();
    }
  }

  return trimmedOutput;
};

export const TerminalActionTimelinePreview = memo(
  ({
    action,
    command,
    output,
    outputUnchanged = false,
    status,
    isError = false,
    isResponse,
    terminalLabel,
    sessions = [],
  }: TerminalActionTimelinePreviewProps) => {
    const normalizedCommand = command?.trim();
    const requestText = normalizedCommand
      ? `$ ${normalizedCommand}`
      : terminalLabel
        ? action === 'view' || action === 'snapshot'
          ? ''
          : `${formatTerminalAction(action)} · ${terminalLabel}`
        : action === 'view' || action === 'snapshot'
          ? ''
          : formatTerminalAction(action);
    const resultText = output ? stripEchoedTerminalCommand(output, normalizedCommand) : '';
    const terminalBorderClass = isError ? 'border-rose-500/45' : 'border-neutral-800';

    return (
      <div
        aria-label={terminalLabel || 'Terminal'}
        className={`min-w-0 overflow-hidden rounded-md border bg-neutral-950 shadow-inner ${terminalBorderClass}`}
      >
        <div className="px-2.5 py-2 font-mono">
          {requestText ? (
            <div className="grid min-w-0 grid-cols-[auto_1fr] items-start text-[10px] leading-[14px] text-neutral-100">
              {normalizedCommand ? (
                <span
                  className="select-none whitespace-pre pr-1 text-emerald-400"
                  aria-hidden="true"
                >
                  {'$ '}
                </span>
              ) : (
                <Terminal size={11} className="mr-1 mt-0.5 shrink-0 text-neutral-500" />
              )}
              <div
                className="min-w-0 whitespace-pre-wrap break-words text-neutral-100"
                title={requestText}
              >
                {normalizedCommand || requestText}
              </div>
            </div>
          ) : null}
          {isResponse ? (
            <div className={requestText ? 'mt-0.5 pl-[16px]' : undefined}>
              {action === 'view' && outputUnchanged && resultText ? (
                <div className="mb-1 text-[10px] leading-[14px] text-neutral-400">
                  No new output · Showing previous read
                </div>
              ) : null}
              {action === 'list' ? (
                <div className="flex snap-x gap-1.5 overflow-x-auto pb-0.5">
                  {sessions.map(session => (
                    <div
                      key={session.id}
                      className="min-w-[132px] max-w-[190px] snap-start rounded border border-white/10 bg-white/5 px-2 py-1.5"
                    >
                      <div
                        className="truncate text-[10px] font-medium text-neutral-200"
                        title={session.name}
                      >
                        {session.name}
                      </div>
                    </div>
                  ))}
                  {sessions.length === 0 ? (
                    <span className="text-[10px] text-neutral-400">No terminal sessions</span>
                  ) : null}
                </div>
              ) : resultText ? (
                <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words text-[10px] leading-[14px] text-neutral-100">
                  {resultText}
                </pre>
              ) : isError ? (
                <div className="text-[10px] text-rose-300">Terminal action failed</div>
              ) : (
                <div
                  className="text-[10px] leading-[14px] text-neutral-400"
                  data-terminal-empty-state
                >
                  {status === 'running'
                    ? 'The terminal is running; no new output was captured.'
                    : 'No terminal output was captured for this action.'}
                </div>
              )}
            </div>
          ) : !requestText ? (
            <div className="text-[10px] leading-[14px] text-neutral-400">
              {action === 'snapshot' ? 'Preparing terminal snapshot…' : 'Reading terminal output…'}
            </div>
          ) : null}
        </div>
      </div>
    );
  }
);
TerminalActionTimelinePreview.displayName = 'TerminalActionTimelinePreview';
