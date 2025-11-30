import { CopyableCodeSnippet } from '@/components/CopyableCodeSnippet';
import { Dialog } from '@/components/Dialog';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { Sparkles } from 'lucide-react';

export type ToolDocumentationSection = 'shell-tools' | 'mcp-tools';

type DocTabId = 'overview' | 'apis';

const DOC_TABS: Array<{ id: DocTabId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'apis', label: 'APIs' },
];

interface ToolDocumentationDialogProps {
  isOpen: boolean;
  onClose: () => void;
  sectionId?: string;
}

export function ToolDocumentationDialog({
  isOpen,
  onClose,
  sectionId,
}: ToolDocumentationDialogProps) {
  const [activeTab, setActiveTab] = useState<DocTabId>('overview');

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

  const createToolCurl = useMemo(
    () =>
      [
        `curl -X POST ${toolApiBaseUrl}/user/tools \\`,
        "  -H 'Content-Type: application/json' \\",
        "  -d '{",
        '    "tool": {',
        '      "name": "Docs Demo Tool",',
        '      "description": "Echoes the provided text.",',
        '      "categories": ["Shell"],',
        '      "type": "script",',
        '      "providerId": "custom",',
        '      "body": {',
        '        "kind": "code",',
        '        "filePath": "main.sh",',
        '        "language": "bash",',
        '        "documentation": "Simple echo script"',
        '      }',
        '    },',
        '    "testCases": []',
        "  }'",
      ].join('\n'),
    [toolApiBaseUrl]
  );

  const updateToolCurl = useMemo(
    () =>
      [
        `curl -X PUT ${toolApiBaseUrl}/user/tools/TOOL_ID \\`,
        "  -H 'Content-Type: application/json' \\",
        "  -d '{",
        '    "tool": {',
        '      "id": "TOOL_ID",',
        '      "name": "Docs Demo Tool",',
        '      "description": "Echo and uppercase text.",',
        '      "categories": ["Shell"],',
        '      "type": "script",',
        '      "providerId": "custom",',
        '      "body": {',
        '        "kind": "code",',
        '        "filePath": "main.sh",',
        '        "language": "bash",',
        '        "documentation": "Simple echo script"',
        '      }',
        '    },',
        '    "testCases": []',
        "  }'",
      ].join('\n'),
    [toolApiBaseUrl]
  );

  const invokeToolCurl = useMemo(
    () =>
      [
        `curl -X POST ${toolApiBaseUrl}/agents/root-agent/tools/execute \\`,
        "  -H 'Content-Type: application/json' \\",
        "  -d '{",
        '    "jsonrpc": "2.0",',
        '    "id": "docs-demo-run",',
        '    "params": {',
        '      "name": "TOOL_ID",',
        '      "arguments": {',
        '        "message": "Hello docs!",',
        '        "x_aglit_ai_tool_reason": "Docs demo invocation"',
        '      }',
        '    },',
        '    "context": {',
        '      "sessionId": "docs-demo-session",',
        '      "agentId": "root-agent"',
        '    },',
        '    "_meta": {',
        '      "sessionId": "docs-demo-session",',
        '      "conversationSessionId": "docs-demo-session",',
        '      "stream": false',
        '    }',
        "  }'",
      ].join('\n'),
    [toolApiBaseUrl]
  );

  const deleteToolCurl = useMemo(
    () => `curl -X DELETE ${toolApiBaseUrl}/user/tools/TOOL_ID`,
    [toolApiBaseUrl]
  );

  const listToolsCurl = useMemo(() => `curl -X GET ${toolApiBaseUrl}/user/tools`, [toolApiBaseUrl]);

  useEffect(() => {
    if (!isOpen) {
      setActiveTab('overview');
      return;
    }
    // Map legacy sectionIds to appropriate tab
    if (sectionId) {
      const apiSections = [
        'create-tool',
        'update-tool',
        'invoke-tool',
        'delete-tool',
        'shell-tools',
        'mcp-tools',
      ];
      if (apiSections.includes(sectionId)) {
        setActiveTab('apis');
      } else if (sectionId === 'overview') {
        setActiveTab('overview');
      }
    }
  }, [isOpen, sectionId]);

  const handleTabChange = useCallback((tabId: DocTabId) => {
    setActiveTab(tabId);
  }, []);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="3xl"
      headerContent={
        <div className="flex flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6">
          <div className="flex items-center gap-3">
            <Sparkles className="h-5 w-5 text-cyan-300" />
            <div>
              <h2 className="text-xl font-semibold text-white">Tools reference</h2>
              <p className="text-xs text-slate-400">
                Create, update, and invoke custom tools via the Tools API.
              </p>
            </div>
          </div>
          <div>
            <div className="flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
              {DOC_TABS.map(tab => {
                const isActive = activeTab === tab.id;
                const tabId = `tool-doc-tab-${tab.id}`;
                const panelId = `tool-doc-panel-${tab.id}`;
                return (
                  <button
                    key={tab.id}
                    id={tabId}
                    role="tab"
                    aria-controls={panelId}
                    aria-selected={isActive}
                    type="button"
                    onClick={() => handleTabChange(tab.id)}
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
          </div>
        </div>
      }
    >
      <div className="space-y-6 text-sm leading-relaxed text-blue-50/90">
        {activeTab === 'overview' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">What is a tool?</h3>
              <p>
                Tools are reusable scripts that agents can invoke to perform tasks. Each tool lives
                in{' '}
                <code className="font-mono text-[11px] text-sky-200">
                  ~/.aglit-ai/tools/&lt;tool-id&gt;/
                </code>{' '}
                and contains a <code className="font-mono text-[11px] text-sky-200">main.sh</code>{' '}
                script that implements the tool logic.
              </p>
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Key concepts</h3>
              <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                <li>
                  <span className="font-semibold text-white">Versioning.</span> The tool directory
                  is a git repository. Every save in the UI commits a new version so you can inspect
                  or roll back via the Versions tab.
                </li>
                <li>
                  <span className="font-semibold text-white">Schemas.</span> The Input and Output
                  tabs capture JSON Schema definitions that drive form rendering and help agents
                  understand how to call the tool.
                </li>
                <li>
                  <span className="font-semibold text-white">Security profiles.</span> Browser
                  profiles and container profiles can be attached to tools for sandboxed execution.
                </li>
                <li>
                  <span className="font-semibold text-white">Invoking other tools.</span> Custom
                  tools can invoke any Built In tool (browser, terminal, desktop app) or MCP tool
                  via the execute API. This allows you to compose complex workflows—for example, a
                  script that navigates a browser, captures data, then processes it with a terminal
                  command. Environment variables like{' '}
                  <code className="font-mono text-[11px] text-sky-200">AGLIT_API_URL</code> are
                  automatically available in{' '}
                  <code className="font-mono text-[11px] text-sky-200">main.sh</code>.
                </li>
                <li>
                  <span className="font-semibold text-white">Live streams.</span> Browser, terminal,
                  and desktop tools automatically start live streams that appear in the UI.
                </li>
              </ul>
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Tool categories</h3>
              <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                <li>
                  <span className="font-semibold text-white">Built In.</span> First-party tools
                  bundled with the desktop app including browser automation, terminal commands, and
                  app controls.
                </li>
                <li>
                  <span className="font-semibold text-white">Custom.</span> Script-based tools you
                  create. Custom tools can invoke any Built In or MCP tool via the execute API,
                  enabling powerful compositions like browser automation combined with terminal
                  commands.
                </li>
                <li>
                  <span className="font-semibold text-white">MCP.</span> Tools provided by connected
                  MCP servers that extend the agent's capabilities.
                </li>
              </ul>
            </section>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Environment variables</h3>
              <p className="mb-2">
                These environment variables are automatically available when your tool executes:
              </p>
              <ul className="list-disc space-y-1 pl-5 text-blue-50/80 text-xs">
                <li>
                  <code className="font-mono text-sky-200">AGLIT_AGENT_ID</code> – current agent ID
                </li>
                <li>
                  <code className="font-mono text-sky-200">AGLIT_SESSION_ID</code> – current session
                  ID for log grouping
                </li>
                <li>
                  <code className="font-mono text-sky-200">AGLIT_SERVER_PORT</code> – Express server
                  port
                </li>
                <li>
                  <code className="font-mono text-sky-200">AGLIT_API_URL</code> – full API base URL
                  (e.g., http://127.0.0.1:49117)
                </li>
                <li>
                  <code className="font-mono text-sky-200">AGLIT_TOOL_ID</code> – the current tool's
                  ID
                </li>
                <li>
                  <code className="font-mono text-sky-200">AGLIT_TOOL_DIR</code> – path to the tool
                  directory
                </li>
              </ul>
            </section>
          </>
        )}
        {activeTab === 'apis' && (
          <>
            <section className="space-y-2">
              <h3 className="text-base font-semibold text-sky-200">List all tools</h3>
              <p>Fetch all available tools including first-party and custom tools.</p>
              <CopyableCodeSnippet code={listToolsCurl} language="bash" />
              <p className="text-xs text-slate-400">
                Returns an array of tool objects with their IDs, names, and configuration.
              </p>
            </section>
            <section className="space-y-2">
              <h3 className="text-base font-semibold text-sky-200">Create a tool</h3>
              <p>
                Create a new custom tool record. After creating the metadata, use{' '}
                <code className="font-mono text-[11px] text-sky-200">/system/write-tool-file</code>{' '}
                to upload <code className="font-mono text-[11px] text-sky-200">main.sh</code> or
                helper files.
              </p>
              <CopyableCodeSnippet code={createToolCurl} language="bash" />
              <p className="text-xs text-slate-400">
                The response contains the new tool ID that you can use for subsequent operations.
              </p>
            </section>
            <section className="space-y-2">
              <h3 className="text-base font-semibold text-sky-200">Update a tool</h3>
              <p>
                Update metadata and schemas for an existing tool. Replace{' '}
                <code className="text-sky-200">TOOL_ID</code> with the target tool.
              </p>
              <CopyableCodeSnippet code={updateToolCurl} language="bash" />
              <p className="text-xs text-slate-400">
                This PUT call commits a new tool version. Pair it with file updates when the
                implementation changes.
              </p>
            </section>
            <section className="space-y-2">
              <h3 className="text-base font-semibold text-sky-200">Invoke a tool</h3>
              <p>
                Use the JSON-RPC endpoint that powers the Tool Test modal. The{' '}
                <code className="font-mono text-[11px] text-sky-200">context</code> object is
                optional but providing a{' '}
                <code className="font-mono text-[11px] text-sky-200">sessionId</code> keeps logs
                grouped.
              </p>
              <CopyableCodeSnippet code={invokeToolCurl} language="bash" />
              <p className="text-xs text-slate-400">
                Replace <code className="text-sky-200">TOOL_ID</code> with the tool name and adjust
                the arguments as needed.
              </p>
            </section>
            <section className="space-y-2">
              <h3 className="text-base font-semibold text-sky-200">Delete a tool</h3>
              <p>
                Delete a tool and its entire directory. Append{' '}
                <code className="font-mono text-[11px] text-sky-200">?version=&lt;n&gt;</code> to
                only remove a historical revision.
              </p>
              <CopyableCodeSnippet code={deleteToolCurl} language="bash" />
              <p className="text-xs text-slate-400">
                Returns <code className="font-mono text-[11px]">204 No Content</code> on success.
                Omitting version deletes the entire tool directory and its git history.
              </p>
            </section>
            <section className="space-y-2">
              <h3 className="text-base font-semibold text-sky-200">Available HTTP APIs</h3>
              <div className="rounded-xl border border-slate-700/60 bg-slate-900/40 overflow-hidden">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-700/60 bg-slate-800/40">
                      <th className="px-3 py-2 text-left font-semibold text-slate-300">
                        Method & Path
                      </th>
                      <th className="px-3 py-2 text-left font-semibold text-slate-300">Purpose</th>
                    </tr>
                  </thead>
                  <tbody className="text-slate-400">
                    <tr className="border-b border-slate-800/40">
                      <td className="px-3 py-2 font-mono text-sky-200">GET /user/tools</td>
                      <td className="px-3 py-2">List first-party and custom tools.</td>
                    </tr>
                    <tr className="border-b border-slate-800/40">
                      <td className="px-3 py-2 font-mono text-sky-200">POST /user/tools</td>
                      <td className="px-3 py-2">Create a custom tool record.</td>
                    </tr>
                    <tr className="border-b border-slate-800/40">
                      <td className="px-3 py-2 font-mono text-sky-200">PUT /user/tools/:toolId</td>
                      <td className="px-3 py-2">Update metadata and schemas.</td>
                    </tr>
                    <tr className="border-b border-slate-800/40">
                      <td className="px-3 py-2 font-mono text-sky-200">
                        DELETE /user/tools/:toolId
                      </td>
                      <td className="px-3 py-2">Remove a version or the entire tool.</td>
                    </tr>
                    <tr className="border-b border-slate-800/40">
                      <td className="px-3 py-2 font-mono text-sky-200">
                        POST /system/write-tool-file
                      </td>
                      <td className="px-3 py-2">Write main.sh or helper files.</td>
                    </tr>
                    <tr className="border-b border-slate-800/40">
                      <td className="px-3 py-2 font-mono text-sky-200">
                        POST /system/read-tool-file
                      </td>
                      <td className="px-3 py-2">Fetch existing implementation files.</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-mono text-sky-200">
                        POST /agents/:agentId/tools/execute
                      </td>
                      <td className="px-3 py-2">Execute any tool via JSON-RPC.</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
