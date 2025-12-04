import { CopyableCodeSnippet } from '@/components/CopyableCodeSnippet';
import { Dialog } from '@/components/Dialog';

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

  // Custom Tools API examples
  const createToolCurl = useMemo(
    () =>
      [
        `curl -X POST ${toolApiBaseUrl}/user/tools \\`,
        "  -H 'Content-Type: application/json' \\",
        "  -d '{",
        '    "name": "my_custom_tool",',
        '    "description": "Description of what my tool does",',
        '    "category": "Shell",',
        '    "inputSchema": {',
        '      "type": "object",',
        '      "properties": {',
        '        "param1": { "type": "string", "description": "First parameter" }',
        '      },',
        '      "required": ["param1"]',
        '    },',
        '    "outputSchema": {',
        '      "type": "object",',
        '      "properties": {',
        '        "result": { "type": "string" }',
        '      }',
        '    }',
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
        '    "name": "my_updated_tool",',
        '    "description": "Updated description",',
        '    "script": "#!/bin/bash\\necho \\"Hello from updated tool\\""',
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
        '    "id": "tool-invocation",',
        '    "params": {',
        '      "name": "my_custom_tool",',
        '      "arguments": {',
        '        "param1": "value1",',
        '        "x_aglit_ai_tool_reason": "Brief explanation of why this tool is being called"',
        '      }',
        '    },',
        '    "context": {',
        '      "sessionId": "my-session",',
        '      "agentId": "root-agent"',
        '    }',
        "  }'",
      ].join('\n'),
    [toolApiBaseUrl]
  );

  const deleteToolCurl = useMemo(
    () => `curl -X DELETE ${toolApiBaseUrl}/user/tools/TOOL_ID`,
    [toolApiBaseUrl]
  );

  const exampleMainSh = useMemo(
    () =>
      `#!/bin/bash
# Example custom tool: Download Aglit logo using browser automation
# This script demonstrates using Browser and App tools via curl

BASE_URL="${toolApiBaseUrl}"
SESSION_ID="custom-tool-session-$(date +%s)"
AGENT_ID="root-agent"

# Helper function to invoke a tool
# Usage: invoke_tool "tool_name" '{"arg": "value"}' "reason for calling"
invoke_tool() {
  local tool_name="$1"
  local args="$2"
  local reason="$3"

  # Merge the reason into the arguments JSON
  local args_with_reason=$(echo "$args" | sed 's/}$/,"x_aglit_ai_tool_reason":"'"$reason"'"}/')

  curl -s -X POST "\${BASE_URL}/agents/\${AGENT_ID}/tools/execute" \\
    -H 'Content-Type: application/json' \\
    -d "{
      \\"jsonrpc\\": \\"2.0\\",
      \\"id\\": \\"invoke-\${tool_name}\\",
      \\"params\\": {
        \\"name\\": \\"\${tool_name}\\",
        \\"arguments\\": \${args_with_reason}
      },
      \\"context\\": {
        \\"sessionId\\": \\"\${SESSION_ID}\\",
        \\"agentId\\": \\"\${AGENT_ID}\\"
      }
    }"
}

echo "Opening browser and navigating to Aglit.ai..."

# Step 1: Navigate to Aglit.ai
invoke_tool "p1_browser_navigate" '{"url": "https://aglit.ai"}' "Navigate to Aglit website to find logo"
sleep 2

echo "Capturing the page to find the logo..."

# Step 2: Capture the desktop view to see the page
invoke_tool "p1_desktop_view" '{"bundleId": "desktop"}' "Capture page state to locate logo element"
sleep 1

echo "Executing JavaScript to get the logo URL..."

# Step 3: Execute JavaScript to find and download the logo
LOGO_RESULT=$(invoke_tool "p1_browser_execute_javascript" '{"code": "const logo = document.querySelector(\\"img[alt*=logo], img[src*=logo], .logo img\\"); logo ? logo.src : null;"}' "Extract logo image URL from page DOM")

# Extract logo URL from result (simplified - adjust based on actual response format)
LOGO_URL=$(echo "$LOGO_RESULT" | grep -o 'https://[^"]*logo[^"]*' | head -1)

if [ -n "$LOGO_URL" ]; then
  echo "Found logo: $LOGO_URL"

  # Step 4: Download the logo
  DOWNLOAD_PATH="$HOME/Downloads/aglit-logo.png"
  curl -s -o "$DOWNLOAD_PATH" "$LOGO_URL"

  echo "Logo saved to: $DOWNLOAD_PATH"

  # Step 5: Open the downloaded logo with Preview (macOS)
  echo "Opening logo in Preview..."
  invoke_tool "p1_desktop_open_application" '{"name": "Preview", "file": "'$DOWNLOAD_PATH'"}' "Open downloaded logo in Preview app"
else
  echo "Could not find logo URL. Taking a desktop capture instead..."
  invoke_tool "p1_desktop_view" '{"bundleId": "desktop"}' "Capture full page screenshot as fallback"
fi

echo "Done!"`,
    [toolApiBaseUrl]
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
              <CopyableCodeSnippet code={createToolCurl} language="bash" />
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Update a tool</h3>
              <p className="mb-2 text-slate-400">
                Update an existing tool's metadata, description, or script:
              </p>
              <CopyableCodeSnippet code={updateToolCurl} language="bash" />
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
              <CopyableCodeSnippet code={invokeToolCurl} language="bash" />
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">Delete a tool</h3>
              <p className="mb-2 text-slate-400">Remove a custom tool from the system:</p>
              <CopyableCodeSnippet code={deleteToolCurl} language="bash" />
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
              <p className="mb-2 text-slate-400">
                This example script demonstrates a complete custom tool that:
              </p>
              <ul className="list-disc space-y-1 pl-5 text-slate-400 mb-4">
                <li>Opens a browser and navigates to aglit.ai</li>
                <li>Takes a snapshot of the page</li>
                <li>Executes JavaScript to find the logo element</li>
                <li>Downloads the logo image</li>
                <li>Opens the downloaded image with Preview (macOS)</li>
              </ul>
              <CopyableCodeSnippet code={exampleMainSh} language="bash" />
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
                  <code className="text-sky-200">p1_browser_navigate</code>,{' '}
                  <code className="text-sky-200">p1_desktop_view</code>, and{' '}
                  <code className="text-sky-200">p1_browser_execute_javascript</code> for web
                  automation.
                </li>
                <li>
                  <span className="font-semibold text-white">App tools.</span> Use{' '}
                  <code className="text-sky-200">p1_desktop_open_application</code> to launch macOS apps
                  with files.
                </li>
              </ul>
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
