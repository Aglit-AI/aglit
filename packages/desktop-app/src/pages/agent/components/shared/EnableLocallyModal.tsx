import ReactDOM from 'react-dom';

import { GradientButton } from '../../../../components/GradientButton';
import { FlexibleTabs } from '../../../../components/layouts/FlexibleTabs';
import { TabContent } from '../../../../components/layouts/TabContent';

interface EnableLocallyModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeTab: 'claude' | 'chatgpt' | 'gemini';
  onTabChange: (tab: 'claude' | 'chatgpt' | 'gemini') => void;
  claudeConfigStatus: 'idle' | 'configuring' | 'success' | 'error';
  chatgptConfigStatus: 'idle' | 'configuring' | 'success' | 'error';
  geminiConfigStatus: 'idle' | 'configuring' | 'success' | 'error';
  chatgptInstructions: string;
  geminiInstructions: string;
  onEnableForClaude: () => void;
  onEnableForChatGPT: () => void;
  onEnableForGemini: () => void;
}

export function EnableLocallyModal({
  isOpen,
  onClose,
  activeTab,
  onTabChange,
  claudeConfigStatus,
  chatgptConfigStatus,
  geminiConfigStatus,
  chatgptInstructions,
  geminiInstructions,
  onEnableForClaude,
  onEnableForChatGPT,
  onEnableForGemini,
}: EnableLocallyModalProps) {
  if (!isOpen) return null;

  return ReactDOM.createPortal(
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-[720px] max-w-[95vw] max-h-[90vh] overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="relative pt-6 pl-6 pr-6 dark:border-neutral-700">
          <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
            Local Test
          </h2>
          <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
            Enables this agent locally on your favorite LLM providers. This enables testing for
            these agents locally. When you enable an agent, the other agents will be disabled to
            prevent confusion.
          </p>
          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-2 rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
            aria-label="Close"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M12 4L4 12M4 4l8 8"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        {/* Tab Navigation */}
        <FlexibleTabs
          tabs={[
            {
              id: 'claude',
              name: 'Claude',
              icon: (
                <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-orange-100 dark:bg-orange-900/20 text-orange-600 dark:text-orange-400 text-[10px] font-bold">
                  C
                </span>
              ),
            },
            // {
            //   id: 'chatgpt',
            //   name: 'ChatGPT',
            //   icon: (
            //     <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-green-100 dark:bg-green-900/20 text-green-600 dark:text-green-400 text-[10px] font-bold">
            //       G
            //     </span>
            //   )
            // },
            {
              id: 'gemini',
              name: 'Gemini',
              icon: (
                <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-blue-100 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 text-[10px] font-bold">
                  G
                </span>
              ),
            },
          ]}
          activeTab={activeTab}
          onTabChange={tabId => onTabChange(tabId as 'claude' | 'chatgpt' | 'gemini')}
          variant="pills"
        />

        <div className="h-px w-full bg-neutral-300/30 dark:bg-white/10" />

        {/* Content */}
        <TabContent className="p-6">
          {/* Claude Section */}
          {activeTab === 'claude' && (
            <div>
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                Claude (MCP Server)
              </h3>
              <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                Enabling will restart Claude Desktop. After it restarts, manually enable this agent
                in Claude's Tool section.
              </p>
              <GradientButton
                variant="primary-light"
                className="w-full shine-button"
                size="md"
                onClick={onEnableForClaude}
                disabled={claudeConfigStatus === 'configuring'}
              >
                {claudeConfigStatus === 'configuring' && 'Publishing & Restarting...'}
                {claudeConfigStatus === 'success' && '✅ Published to Claude'}
                {claudeConfigStatus === 'error' && '❌ Enable Failed - Try Again'}
                {claudeConfigStatus === 'idle' && 'Enable for Claude'}
              </GradientButton>
            </div>
          )}

          {/* ChatGPT Section */}
          {activeTab === 'chatgpt' && (
            <div>
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                ChatGPT (Custom Instructions)
              </h3>
              <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                Generate custom GPT instructions that you can copy and paste into ChatGPT to create
                a custom GPT with this agent's capabilities.
              </p>
              <GradientButton
                variant="primary-light"
                className="w-full shine-button"
                size="md"
                onClick={onEnableForChatGPT}
                disabled={chatgptConfigStatus === 'configuring'}
              >
                {chatgptConfigStatus === 'configuring' && 'Generating Instructions...'}
                {chatgptConfigStatus === 'success' && '✅ Instructions Generated'}
                {chatgptConfigStatus === 'error' && '❌ Generation Failed - Try Again'}
                {chatgptConfigStatus === 'idle' && 'Generate ChatGPT Instructions'}
              </GradientButton>

              {/* Show instructions when generated */}
              {chatgptConfigStatus === 'success' && chatgptInstructions && (
                <div className="mt-4 p-4 bg-neutral-50 dark:bg-neutral-900 rounded-lg">
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                      Custom GPT Instructions
                    </h4>
                    <button
                      onClick={() => navigator.clipboard.writeText(chatgptInstructions)}
                      className="px-2 py-1 text-xs bg-sky-100 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 rounded hover:bg-sky-200 dark:hover:bg-sky-900/40 transition-colors"
                    >
                      Copy
                    </button>
                  </div>
                  <pre className="text-xs text-neutral-700 dark:text-neutral-300 whitespace-pre-wrap max-h-32 overflow-y-auto">
                    {chatgptInstructions}
                  </pre>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                    Copy these instructions and paste them into a new Custom GPT in ChatGPT.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Gemini Section */}
          {activeTab === 'gemini' && (
            <div>
              <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                Gemini CLI (MCP Server)
              </h3>
              <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                Launch Gemini CLI with your agent's MCP server in a new terminal window. This
                enables testing your agent locally with Google's Gemini models.
              </p>
              <GradientButton
                variant="primary-light"
                className="w-full shine-button"
                size="md"
                onClick={onEnableForGemini}
                disabled={geminiConfigStatus === 'configuring'}
              >
                {geminiConfigStatus === 'configuring' && 'Launching Terminal...'}
                {geminiConfigStatus === 'success' && '✅ Terminal Launched'}
                {geminiConfigStatus === 'error' && '❌ Launch Failed - Try Again'}
                {geminiConfigStatus === 'idle' && 'Launch Gemini CLI'}
              </GradientButton>

              {/* Show instructions when launched or on error */}
              {(geminiConfigStatus === 'success' || geminiConfigStatus === 'error') &&
                geminiInstructions && (
                  <div className="mt-4 p-4 bg-neutral-50 dark:bg-neutral-900 rounded-lg">
                    <div className="flex items-center justify-between mb-2">
                      <h4 className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                        {geminiConfigStatus === 'success'
                          ? 'Terminal Launched Successfully'
                          : 'Manual Setup Instructions'}
                      </h4>
                      <button
                        onClick={() => navigator.clipboard.writeText(geminiInstructions)}
                        className="px-2 py-1 text-xs bg-sky-100 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 rounded hover:bg-sky-200 dark:hover:bg-sky-900/40 transition-colors"
                      >
                        Copy
                      </button>
                    </div>
                    <pre className="text-xs text-neutral-700 dark:text-neutral-300 whitespace-pre-wrap max-h-32 overflow-y-auto">
                      {geminiInstructions}
                    </pre>
                    {geminiConfigStatus === 'success' && (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                        Gemini CLI is now running in a new terminal window. Your agent's tools are
                        available for testing.
                      </p>
                    )}
                    {geminiConfigStatus === 'error' && (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                        Terminal launch failed. Please run the command above manually in your
                        terminal.
                      </p>
                    )}
                  </div>
                )}
            </div>
          )}
        </TabContent>
      </div>
    </div>,
    document.body
  );
}
