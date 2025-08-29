import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Play, Square, Save, Eye, Code, Trash2, Edit, Plus, ArrowRight, Globe, Mouse, Keyboard, Navigation, Clock, AlertCircle, ExternalLink } from 'lucide-react';
import { PageLayout } from './PageLayout';

interface RecordedAction {
  id: string;
  type: 'click' | 'type' | 'scroll' | 'wait' | 'navigate';
  selector?: string;
  value?: string;
  coordinates?: { x: number; y: number };
  timestamp: number;
  description: string;
}

interface TemplateVariable {
  id: string;
  name: string;
  description: string;
  type: 'text' | 'number' | 'url' | 'file';
  defaultValue?: string;
  required: boolean;
}

interface BrowserRecorderProps {
  onNavigate?: (view: string) => void;
}

interface OutputElement {
  id: string;
  name: string;
  selector: string;
  type: 'text' | 'attribute' | 'html';
  attribute?: string;
  description: string;
}

interface CustomTool {
  id: string;
  name: string;
  description: string;
  actions: RecordedAction[];
  variables: TemplateVariable[];
  outputs: OutputElement[];
  url: string;
  category: string;
}

export function BrowserRecorder({ onNavigate }: BrowserRecorderProps) {
  const [recordedActions, setRecordedActions] = useState<RecordedAction[]>([]);
  const [currentUrl, setCurrentUrl] = useState('https://www.google.com');
  const [toolName, setToolName] = useState('');
  const [toolDescription, setToolDescription] = useState('');
  const [toolCategory, setToolCategory] = useState('automation');
  const [customTools, setCustomTools] = useState<CustomTool[]>([]);
  const [selectedTool, setSelectedTool] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [previewOutput, setPreviewOutput] = useState('');
  const [templateVariables, setTemplateVariables] = useState<TemplateVariable[]>([]);
  const [newVariableName, setNewVariableName] = useState('');
  const [newVariableDescription, setNewVariableDescription] = useState('');
  const [urlInput, setUrlInput] = useState('https://www.google.com');
  const [chromeWindowOpen, setChromeWindowOpen] = useState(false);

  // Initialize URL input with current URL
  useEffect(() => {
    setUrlInput(currentUrl);
  }, [currentUrl]);

  // Start Chrome recording session
  const startChromeRecording = async () => {
    try {
      const response = await fetch('http://localhost:8080/api/selenium/start-recording', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: currentUrl })
      });
      
      if (response.ok) {
        setChromeWindowOpen(true);
        setIsRecording(true);
        setRecordedActions([]);
        setPreviewOutput('');
        console.log('Chrome recording started');
      } else {
        const errorData = await response.json();
        
        // Check if it's a stale session error
        if (errorData.error && errorData.error.includes('target window already closed')) {
          console.log('Detected stale Chrome session, resetting...');
          
          // Reset the Selenium service
          const resetResponse = await fetch('http://localhost:8080/api/selenium/reset', {
            method: 'POST'
          });
          
          if (resetResponse.ok) {
            console.log('Selenium service reset successfully, retrying...');
            
            // Retry the recording
            const retryResponse = await fetch('http://localhost:8080/api/selenium/start-recording', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ url: currentUrl })
            });
            
            if (retryResponse.ok) {
              setChromeWindowOpen(true);
              setIsRecording(true);
              setRecordedActions([]);
              setPreviewOutput('');
              console.log('Chrome recording started after reset');
            } else {
              alert('Failed to start Chrome recording after reset. Please try again.');
            }
          } else {
            alert('Failed to reset Chrome session. Please restart the server.');
          }
        } else {
          alert('Failed to start Chrome recording. Make sure the server is running.');
        }
      }
    } catch (error) {
      console.error('Failed to start Chrome recording:', error);
      alert('Failed to connect to recording server.');
    }
  };

  // Stop Chrome recording session
  const stopChromeRecording = async () => {
    try {
      const response = await fetch('http://localhost:8080/api/selenium/stop-recording', {
        method: 'POST'
      });
      
      if (response.ok) {
        const result = await response.json();
        setRecordedActions(result.actions || []);
        setChromeWindowOpen(false);
        setIsRecording(false);
        console.log('Chrome recording stopped, actions:', result.actions);
      }
    } catch (error) {
      console.error('Failed to stop Chrome recording:', error);
    }
  };

  // Poll for captured text during recording
  useEffect(() => {
    let interval: NodeJS.Timeout;
    
    if (isRecording && chromeWindowOpen) {
      interval = setInterval(async () => {
        try {
          const response = await fetch('http://localhost:8080/api/selenium/captured-text');
          if (response.ok) {
            const result = await response.json();
            if (result.text && result.text !== previewOutput) {
              setPreviewOutput(result.text);
            }
          }
        } catch (error) {
          // Silently fail - don't spam console during recording
        }
      }, 1000);
    }
    
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isRecording, chromeWindowOpen, previewOutput]);

  // Load existing custom tools on mount
  useEffect(() => {
    loadCustomTools();
  }, []);

  const loadCustomTools = async () => {
    try {
      const response = await fetch('http://localhost:8080/api/custom-tools');
      if (response.ok) {
        const tools = await response.json();
        setCustomTools(tools);
      }
    } catch (error) {
      console.error('Failed to load custom tools:', error);
    }
  };


  const deleteTool = async (toolId: string) => {
    if (!confirm('Are you sure you want to delete this tool?')) return;

    try {
      const response = await fetch(`http://localhost:8080/api/custom-tools/${toolId}`, {
        method: 'DELETE'
      });

      if (response.ok) {
        await loadCustomTools();
        if (selectedTool === toolId) {
          setSelectedTool(null);
          setToolName('');
          setToolDescription('');
        }
      }
    } catch (error) {
      console.error('Failed to delete tool:', error);
    }
  };

  const createTool = () => {
    if (!toolName.trim()) {
      alert('Please enter a tool name');
      return;
    }

    if (!previewOutput.trim() && recordedActions.length === 0) {
      alert('Please record some data or actions first');
      return;
    }

    const tool: CustomTool = {
      id: Date.now().toString(),
      name: toolName,
      description: toolDescription,
      actions: recordedActions,
      variables: templateVariables,
      outputs: [{
        id: Date.now().toString(),
        name: 'result',
        selector: '', // Will be determined from captured text
        type: 'text',
        description: 'Captured data from browser'
      }],
      url: currentUrl,
      category: toolCategory
    };

    saveTool(tool);
  };

  const saveTool = async (tool: CustomTool) => {
    try {
      const response = await fetch('http://localhost:8080/api/custom-tools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tool)
      });

      if (response.ok) {
        await loadCustomTools();
        // Reset form
        setToolName('');
        setToolDescription('');
        setPreviewOutput('');
        setRecordedActions([]);
        setTemplateVariables([]);
        setNewVariableName('');
        setNewVariableDescription('');
        alert('Browser tool created successfully!');
      }
    } catch (error) {
      console.error('Failed to save tool:', error);
      alert('Failed to save tool. Please try again.');
    }
  };

  const addTemplateVariable = () => {
    if (!newVariableName.trim()) return;
    
    const newVariable: TemplateVariable = {
      id: Date.now().toString(),
      name: newVariableName,
      description: newVariableDescription,
      type: 'text',
      required: true
    };
    
    setTemplateVariables(prev => [...prev, newVariable]);
    setNewVariableName('');
    setNewVariableDescription('');
  };

  const removeTemplateVariable = (id: string) => {
    setTemplateVariables(prev => prev.filter(v => v.id !== id));
  };

  return (
    <PageLayout title="Browser Tools" Icon={Code as any}>
      {/* Main Content */}
      <div className="bg-warm-100/50 dark:bg-dark-surface-100/50 rounded-2xl p-6 border border-warm-200 dark:border-dark-surface-300">
        <div className="flex items-center gap-3 mb-6">
          <Code className="text-warm-600 dark:text-dark-surface-600" size={20} />
          <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Create Browser Tool</h2>
        </div>

        <div className="grid lg:grid-cols-[320px_1fr] gap-6">
          {/* Left Sidebar - Tool Configuration */}
          <div className="space-y-6">
            {/* Tool Basic Info */}
            <div className="bg-white dark:bg-dark-surface-100 rounded-lg p-4 border border-warm-300 dark:border-dark-surface-400">
              <h3 className="text-sm font-semibold text-warm-900 dark:text-dark-bg-800 mb-4">Tool Configuration</h3>
              
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-warm-700 dark:text-dark-surface-600 mb-2">Tool Name</label>
                  <input
                    type="text"
                    value={toolName}
                    onChange={(e) => setToolName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-warm-300 dark:border-dark-surface-400 rounded-lg bg-white dark:bg-dark-surface-100"
                    placeholder="e.g., Extract Product Price"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-warm-700 dark:text-dark-surface-600 mb-2">Description</label>
                  <textarea
                    value={toolDescription}
                    onChange={(e) => setToolDescription(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-warm-300 dark:border-dark-surface-400 rounded-lg h-16 resize-none bg-white dark:bg-dark-surface-100"
                    placeholder="What does this tool do?"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-warm-700 dark:text-dark-surface-600 mb-2">Category</label>
                  <select
                    value={toolCategory}
                    onChange={(e) => setToolCategory(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-warm-300 dark:border-dark-surface-400 rounded-lg bg-white dark:bg-dark-surface-100"
                  >
                    <option value="automation">Automation</option>
                    <option value="data-extraction">Data Extraction</option>
                    <option value="testing">Testing</option>
                    <option value="monitoring">Monitoring</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Template Variables */}
            <div className="bg-white dark:bg-dark-surface-100 rounded-lg p-4 border border-warm-300 dark:border-dark-surface-400">
              <h3 className="text-sm font-semibold text-warm-900 dark:text-dark-bg-800 mb-4">Template Variables</h3>
              
              <div className="space-y-3">
                <div className="space-y-2">
                  <input
                    type="text"
                    value={newVariableName}
                    onChange={(e) => setNewVariableName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-warm-300 dark:border-dark-surface-400 rounded-lg bg-white dark:bg-dark-surface-100"
                    placeholder="Variable name (e.g., SEARCH_TERM)"
                  />
                  <input
                    type="text"
                    value={newVariableDescription}
                    onChange={(e) => setNewVariableDescription(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-warm-300 dark:border-dark-surface-400 rounded-lg bg-white dark:bg-dark-surface-100"
                    placeholder="Description"
                  />
                  <button
                    onClick={addTemplateVariable}
                    disabled={!newVariableName.trim()}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 text-sm bg-accent-yellow hover:bg-accent-yellow/80 disabled:bg-gray-300 text-warm-900 rounded-lg font-medium transition-colors"
                  >
                    <Plus size={14} />
                    Add Variable
                  </button>
                </div>

                {templateVariables.length > 0 && (
                  <div className="space-y-2">
                    {templateVariables.map(variable => (
                      <div key={variable.id} className="flex items-center justify-between p-2 bg-warm-50 dark:bg-dark-surface-200 rounded text-sm">
                        <div>
                          <div className="font-mono text-blue-600">{`{${variable.name}}`}</div>
                          <div className="text-xs text-warm-600">{variable.description}</div>
                        </div>
                        <button
                          onClick={() => removeTemplateVariable(variable.id)}
                          className="text-warm-400 hover:text-red-600 p-1"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Preview Output */}
            <div className="bg-white dark:bg-dark-surface-100 rounded-lg p-4 border border-warm-300 dark:border-dark-surface-400">
              <h3 className="text-sm font-semibold text-warm-900 dark:text-dark-bg-800 mb-4">Preview Output</h3>
              
              <div className="bg-warm-50 dark:bg-dark-surface-200 border border-warm-300 dark:border-dark-surface-400 rounded-lg p-4 h-24 overflow-y-auto">
                {previewOutput ? (
                  <div className="font-mono text-xs text-warm-800 dark:text-dark-bg-700 whitespace-pre-wrap">
                    {previewOutput}
                  </div>
                ) : (
                  <div className="text-warm-500 dark:text-dark-surface-500 text-xs italic">
                    {isRecording && chromeWindowOpen
                      ? "Select/highlight text in Chrome - it will appear here automatically."
                      : "Click 'Open Chrome & Record' to start capturing data from the browser."
                    }
                  </div>
                )}
              </div>

              {isRecording && chromeWindowOpen && (
                <div className="mt-3 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-700 rounded-lg">
                  <div className="flex items-center gap-2 text-blue-700 dark:text-blue-300 text-xs font-medium mb-2">
                    <Eye size={14} />
                    Chrome Text Capture Active
                  </div>
                  <div className="text-blue-600 dark:text-blue-400 text-xs mb-2">
                    Text capture is active in Chrome - highlight/select text and it will appear below automatically:
                  </div>
                  <textarea
                    value={previewOutput}
                    onChange={(e) => setPreviewOutput(e.target.value)}
                    placeholder="Selected text will appear here automatically, or type/paste manually..."
                    className="w-full px-3 py-2 text-xs border border-blue-300 dark:border-blue-600 rounded bg-white dark:bg-blue-950 text-blue-900 dark:text-blue-100"
                    rows={2}
                  />
                </div>
              )}
            </div>

            {/* Create Tool Button */}
            <button
              onClick={createTool}
              disabled={!toolName || !previewOutput}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white rounded-lg font-medium transition-colors"
            >
              <Save size={16} />
              Create Tool
            </button>

            {/* Existing Tools List */}
            {customTools.length > 0 && (
              <div className="bg-white dark:bg-dark-surface-100 rounded-lg p-4 border border-warm-300 dark:border-dark-surface-400">
                <h3 className="text-sm font-semibold text-warm-900 dark:text-dark-bg-800 mb-4">Your Browser Tools</h3>
                
                <div className="space-y-2">
                  {customTools.map(tool => (
                    <div key={tool.id} className="p-3 border border-warm-300 dark:border-dark-surface-400 rounded-lg hover:bg-warm-50 dark:hover:bg-dark-surface-200">
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="font-medium text-sm text-warm-900 dark:text-dark-bg-800">{tool.name}</div>
                          <div className="text-xs text-warm-600 dark:text-dark-surface-600 mt-1">{tool.description}</div>
                          <div className="text-xs text-warm-500 dark:text-dark-surface-500 mt-2">
                            <span className="px-2 py-1 bg-warm-200 dark:bg-dark-surface-300 rounded">{tool.category}</span>
                          </div>
                        </div>
                        <button
                          onClick={() => deleteTool(tool.id)}
                          className="text-warm-400 hover:text-red-600 p-1"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right Content - Chrome Recording */}
          <div className="bg-white dark:bg-dark-surface-100 rounded-lg border border-warm-300 dark:border-dark-surface-400 overflow-hidden">
            <div className="h-12 border-b border-warm-300 dark:border-dark-surface-400 bg-warm-50 dark:bg-dark-surface-200 flex items-center px-4 gap-3">
              <Globe size={16} className="text-warm-600 dark:text-dark-surface-600" />
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (urlInput !== currentUrl) {
                      setCurrentUrl(urlInput);
                    }
                  }
                }}
                className="flex-1 px-3 py-1 text-sm border border-warm-300 dark:border-dark-surface-400 rounded bg-white dark:bg-dark-surface-100"
                placeholder="Enter URL to record from"
                disabled={isRecording}
              />
              <button 
                onClick={() => {
                  if (urlInput !== currentUrl) {
                    setCurrentUrl(urlInput);
                  }
                }}
                disabled={urlInput === currentUrl || isRecording}
                className="px-3 py-1 text-sm bg-accent-yellow hover:bg-accent-yellow/80 disabled:bg-gray-400 disabled:cursor-not-allowed text-warm-900 rounded transition-colors"
              >
                Set URL
              </button>
              
              <div className="w-px h-6 bg-warm-300 dark:bg-dark-surface-400"></div>
              
              <button
                onClick={isRecording ? stopChromeRecording : startChromeRecording}
                className={`flex items-center gap-2 px-4 py-1 text-sm rounded font-medium transition-colors ${
                  isRecording 
                    ? 'bg-red-600 hover:bg-red-700 text-white' 
                    : 'bg-blue-600 hover:bg-blue-700 text-white'
                }`}
              >
                {isRecording ? (
                  <>
                    <Square size={14} />
                    Stop Recording
                  </>
                ) : (
                  <>
                    <ExternalLink size={14} />
                    Open Chrome & Record
                  </>
                )}
              </button>
              
              {previewOutput && !isRecording && (
                <button
                  onClick={() => {
                    setPreviewOutput('');
                    setRecordedActions([]);
                  }}
                  className="flex items-center gap-2 px-3 py-1 text-sm rounded font-medium bg-gray-600 hover:bg-gray-700 text-white transition-colors"
                >
                  <Trash2 size={14} />
                  Clear
                </button>
              )}
            </div>
            
            <div className="h-[600px] p-6 flex flex-col justify-center items-center bg-warm-50 dark:bg-dark-surface-200">
              {isRecording && chromeWindowOpen ? (
                <div className="text-center max-w-md">
                  <div className="flex items-center justify-center gap-3 mb-4">
                    <div className="w-4 h-4 bg-green-500 rounded-full animate-pulse"></div>
                    <ExternalLink size={24} className="text-blue-600" />
                    <span className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Chrome Recording Active</span>
                  </div>
                  <p className="text-warm-700 dark:text-dark-surface-600 mb-4">
                    A Chrome window is open and recording your actions. Navigate to your target site and:
                  </p>
                  <ul className="text-sm text-warm-600 dark:text-dark-surface-500 space-y-2 mb-6">
                    <li>• Click buttons and links (automatically recorded)</li>
                    <li>• Fill in forms (automatically recorded)</li>
                    <li>• Select/highlight text to capture data</li>
                  </ul>
                  <div className="p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-700 rounded-lg">
                    <p className="text-xs text-blue-700 dark:text-blue-300">
                      Use your existing Okta/SSO logins - this is a real Chrome browser!
                    </p>
                  </div>
                </div>
              ) : (
                <div className="text-center max-w-md">
                  <ExternalLink size={48} className="text-warm-400 dark:text-dark-surface-400 mx-auto mb-4" />
                  <h3 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800 mb-2">
                    Chrome Browser Recording
                  </h3>
                  <p className="text-warm-700 dark:text-dark-surface-600 mb-4">
                    Record actions in a real Chrome browser window. Perfect for enterprise applications with SSO.
                  </p>
                  <div className="text-sm text-warm-600 dark:text-dark-surface-500 space-y-2">
                    <p>✓ Real browser with cookies and session state</p>
                    <p>✓ Works with Okta, SAML, and other enterprise auth</p>
                    <p>✓ Automatically captures clicks, typing, and text selection</p>
                    <p>✓ Chrome extensions supported</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </PageLayout>
  );
}