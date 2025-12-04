import { CopyableCodeSnippet } from '../../../../../components/CopyableCodeSnippet';
import { TerminalPreview } from './TerminalPreview';

interface StdIoConnectorSectionProps {
  configSnippet: string;
  command: string;
  statusMessage: string;
  serverKey: string;
  onCopyCommand: () => void;
  showCommandCopy: boolean;
}

export const StdIoConnectorSection = ({
  configSnippet,
  command,
  statusMessage,
  serverKey,
  onCopyCommand,
  showCommandCopy,
}: StdIoConnectorSectionProps) => (
  <div>
    <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3 space-y-1">
      <p className="font-medium">Add the standalone MCP server over stdio:</p>
      <ol className="list-decimal list-inside space-y-1 ml-2">
        <li>
          Update your MCP config (Claude Desktop/CLI: <code>~/.claude.json</code>, Codex CLI:{' '}
          <code>~/.config/codex/config.json</code>).
        </li>
        <li>
          Insert the JSON entry below under <code>"mcpServers"</code>.
        </li>
        <li>Restart your MCP client so it picks up the {serverKey} entry.</li>
      </ol>
    </div>

    <CopyableCodeSnippet code={configSnippet || statusMessage} />

    <div className="mt-4 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs text-neutral-600 dark:text-neutral-400">
          Fallback command (prints packaged path):
        </p>
        {showCommandCopy && (
          <button
            onClick={onCopyCommand}
            className="ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
            title="Copy command"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
              />
            </svg>
          </button>
        )}
      </div>
      <TerminalPreview
        commands={[command]}
        loading={false}
        emptyMessage="Unable to generate command."
      />
    </div>
  </div>
);
