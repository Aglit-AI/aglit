/**
 * ChatDocsDialog - Session APIs Documentation Dialog
 *
 * Shows documentation for the chat/session APIs including:
 * - Overview of how chats work
 * - API examples for creating and continuing chats
 */
import { memo, useState } from 'react';

import { Dialog } from '../../Dialog';
import { DocsExamples } from '../../docs/DocsExamples';

export interface ChatDocsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  baseUrl: string;
}

export const ChatDocsDialog = memo(function ChatDocsDialog({
  isOpen,
  onClose,
  baseUrl,
}: ChatDocsDialogProps) {
  const [activeTab, setActiveTab] = useState<'overview' | 'api'>('overview');
  const operationIds = ['executeTool'];

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Session APIs" maxWidth="2xl">
      <div className="flex flex-col gap-4">
        <div className="flex flex-nowrap gap-2 border-b border-slate-800/60 pb-2 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
          {[
            { id: 'overview', label: 'Overview' },
            { id: 'api', label: 'APIs' },
          ].map(tab => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as 'overview' | 'api')}
                className={`flex-shrink-0 rounded-t-lg border-b-2 px-4 py-2 text-sm font-semibold transition ${
                  isActive
                    ? 'border-sky-400 text-sky-100'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="space-y-4 text-sm leading-relaxed text-blue-50/90">
          {activeTab === 'overview' ? (
            <>
              <section className="space-y-2">
                <p>
                  Chats run entirely on your desktop. The root agent exposes the same HTTP surface
                  used by the MCP bridge, so local automations can open or continue conversations
                  without extra credentials.
                </p>
              </section>
              <section>
                <ul className="list-disc space-y-1 pl-5 text-blue-50/80">
                  <li>
                    Use `p1_chat` with action: &quot;send_message&quot; to start a fresh conversation
                    with attachments.
                  </li>
                  <li>
                    Add a `context` string when creating the chat to feed hidden instructions to the
                    provider (not shown to the end user).
                  </li>
                  <li>
                    To continue an existing session, pass the `sessionId` from the first response to
                    a subsequent `send_message` action.
                  </li>
                  <li>
                    Image attachments are auto-compressed to ≤50KB; larger images are automatically
                    resized.
                  </li>
                  <li>
                    Local tool execution runs through our IPC broker (`@aglit-ai/sdk`). Remote/public
                    callers still hit `POST /agents/root-agent/tools/execute` on localhost, but only via the
                    Remote Access proxy that enforces 2FA, signing, and encryption.
                  </li>
                  <li>
                    Publishing a chat exposes a secure domain. Toggle{' '}
                    <code className="font-mono text-[11px]">Require API key</code> in the Publishing
                    tab to generate keys for remote callers (they must send
                    <code className="mx-1 font-mono text-[11px] text-sky-200">X-API-Key</code> with
                    every request).
                  </li>
                </ul>
              </section>
            </>
          ) : (
            <>
              <section className="space-y-2">
                <h3 className="text-base font-semibold text-sky-200">Create chat</h3>
                <p>
                  Spawn a new session with an initial user instruction and optional attachments.
                  Save the `Session:` identifier from the response for follow-ups.
                </p>
                <DocsExamples
                  baseUrl={baseUrl}
                  operationIds={operationIds}
                  exampleIds={['executeTool:createChat', 'executeTool:followUpChat']}
                  exampleGroup="tools"
                />
              </section>
              <section className="space-y-2">
                <p className="text-xs text-slate-400">
                  If the agent is published with API keys enabled, include the header
                  <code className="mx-1 font-mono text-[11px] text-sky-200">
                    X-API-Key: &lt;key&gt;
                  </code>{' '}
                  when calling these endpoints.
                </p>
              </section>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
});
