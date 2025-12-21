import { Dialog } from '@/components/Dialog';
import { DocsExamples } from '@/components/docs/DocsExamples';

import { useCallback, useMemo, useState } from 'react';

import { Wrench } from 'lucide-react';

type CustomDocTabId = 'overview' | 'apis' | 'example';

const CUSTOM_DOC_TABS: Array<{ id: CustomDocTabId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'apis', label: 'APIs' },
  { id: 'example', label: 'Example' },
];

interface CustomToolDocumentationDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CustomToolDocumentationDialog({
  isOpen,
  onClose,
}: CustomToolDocumentationDialogProps) {
  const [activeTab, setActiveTab] = useState<CustomDocTabId>('overview');

  const serverPortHint = useMemo(() => {
    if (typeof window !== 'undefined' && typeof (window as any) === 'object') {
      const fromWindow = (window as any).AGLIT_SERVER_PORT;
      if (typeof fromWindow === 'string' && fromWindow.trim().length > 0) {
        return fromWindow.trim();
      }
      if (typeof fromWindow === 'number') {
        return String(fromWindow);
      }
    }
    if (typeof process !== 'undefined' && process?.env) {
      const envPort =
        (typeof process.env.SERVER_PORT === 'string' && process.env.SERVER_PORT.trim()) ||
        (typeof process.env.PORT === 'string' && process.env.PORT.trim());
      if (envPort) {
        return envPort;
      }
    }
    return '49117';
  }, []);

  const toolApiBaseUrl = useMemo(() => `http://localhost:${serverPortHint}`, [serverPortHint]);

  const handleTabChange = useCallback((tabId: CustomDocTabId) => {
    setActiveTab(tabId);
  }, []);

  const toolOperationIds = useMemo(
    () => ({
      create: ['createTool'],
      update: ['updateTool'],
      invoke: ['executeTool'],
      remove: ['deleteTool'],
      write: ['writeToolFile'],
    }),
    []
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="4xl"
      headerContent={
        <div className="flex flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6">
          <div className="flex items-center gap-3">
            <Wrench className="h-5 w-5 text-cyan-300" />
            <div>
              <h2 className="text-xl font-semibold text-white">Custom Tools</h2>
              <p className="text-xs text-slate-400">
                Learn how to create, manage, and invoke custom tools programmatically.
              </p>
            </div>
          </div>
          <div>
            <div className="flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
              {CUSTOM_DOC_TABS.map(tab => {
                const isActive = activeTab === tab.id;
                const tabId = `custom-tool-doc-tab-${tab.id}`;
                const panelId = `custom-tool-doc-panel-${tab.id}`;
                return (
                  <button
                    key={tab.id}
                    id={tabId}
                    role="tab"
                    aria-controls={panelId}
                    aria-selected={isActive}
                    type="button"
                    onClick={() => handleTabChange(tab.id)}
                    className={`flex-shrink-0 rounded-t-lg border-b-2 px-3 py-2 text-sm font-semibold transition flex items-center gap-1.5 ${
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
          </div>
        </div>
      }
    >
      <div className="space-y-6 text-sm leading-relaxed text-blue-50/90 max-h-[65vh] overflow-y-auto">
        {activeTab === 'overview' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">What are custom tools?</h3>
              <p>
                Custom tools are user-defined actions that extend your agent's capabilities. They
                can be shell scripts, API calls, or compositions of built-in tools. Custom tools
                live in{' '}
                <code className="font-mono text-sky-200 bg-slate-800/50 px-1.5 py-0.5 rounded">
                  ~/.aglit-ai/tools/&lt;tool-id&gt;/
                </code>{' '}
                and are version-controlled with git.
              </p>
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Tool categories</h3>
              <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                <li>
                  <span className="font-semibold text-white">Shell.</span> Execute shell commands
                  and scripts with full access to system utilities.
                </li>
                <li>
                  <span className="font-semibold text-white">Browser.</span> Compose browser
                  automation workflows using built-in browser tools.
                </li>
                <li>
                  <span className="font-semibold text-white">App.</span> Automate macOS applications
                  and system interactions.
                </li>
                <li>
                  <span className="font-semibold text-white">MCP.</span> Create tools that bridge to
                  external MCP servers.
                </li>
              </ul>
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Tool structure</h3>
              <p className="mb-2">Each custom tool contains:</p>
              <div className="rounded-lg bg-slate-950/60 p-3 font-mono text-xs text-slate-300">
                <pre>
                  {`~/.aglit-ai/tools/<tool-id>/
├── tool.json      # Tool metadata and schema
├── main.sh        # Entry point script (or main.py, etc.)
└── README.md      # Optional documentation`}
                </pre>
              </div>
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Getting started</h3>
              <p>
                Use the Tool Builder in the app to create custom tools visually, or use the REST API
                to manage them programmatically. Check the <strong>APIs</strong> tab for endpoint
                documentation and the <strong>Example</strong> tab for a complete working script.
              </p>
            </section>
          </>
        )}

        {activeTab === 'apis' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Create a tool</h3>
              <p className="mb-2 text-slate-400">
                Create a new custom tool with metadata and input/output schemas:
              </p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.create}
                exampleGroup="tools"
              />
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Update a tool</h3>
              <p className="mb-2 text-slate-400">
                Update an existing tool's metadata, description, or script:
              </p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.update}
                exampleGroup="tools"
              />
              <p className="mt-2 text-xs text-slate-400">
                Replace <code className="text-sky-200">TOOL_ID</code> with the actual tool
                identifier.
              </p>
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Invoke a tool</h3>
              <p className="mb-2 text-slate-400">
                Execute a custom tool with arguments via JSON-RPC:
              </p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.invoke}
                exampleIds={['executeTool:shellTool']}
                exampleGroup="tools"
              />
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Delete a tool</h3>
              <p className="mb-2 text-slate-400">Remove a custom tool from the system:</p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.remove}
                exampleGroup="tools"
              />
              <p className="mt-2 text-xs text-slate-400">
                Replace <code className="text-sky-200">TOOL_ID</code> with the actual tool
                identifier.
              </p>
            </section>
          </>
        )}

        {activeTab === 'example' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Example: main.sh</h3>
              <p className="mb-4 text-slate-400">
                Upload a working <code className="text-sky-200">main.sh</code> implementation for
                the tool you created. The example below writes a simple shell script into the tool
                directory so it can be executed immediately.
              </p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.write}
                exampleGroup="tools"
              />
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Key concepts</h3>
              <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                <li>
                  <span className="font-semibold text-white">invoke_tool helper.</span> Wraps the
                  JSON-RPC call to execute any built-in tool.
                </li>
                <li>
                  <span className="font-semibold text-white">Session ID.</span> Groups related tool
                  invocations for context and logging.
                </li>
                <li>
                  <span className="font-semibold text-white">Browser tools.</span> Use{' '}
                  <code className="text-sky-200">p1_browser_session</code> (operation=navigate),{' '}
                  <code className="text-sky-200">p1_desktop_window</code> (action=view), and{' '}
                  <code className="text-sky-200">p1_browser_action</code>{' '}
                  (operation=execute_javascript) for web automation.
                </li>
                <li>
                  <span className="font-semibold text-white">App tools.</span> Use{' '}
                  <code className="text-sky-200">p1_desktop_app</code> (action=open) to launch macOS
                  apps with files.
                </li>
              </ul>
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
