import React, { useState, useEffect } from 'react';

import { Code, Play, X, Terminal, Globe } from 'lucide-react';

import { useVariableSubstitution } from '../../hooks/useVariableSubstitution';
import { useChatStateStore } from '../../stores/chatStateStore';
import { MCPTool } from '../../types/toolTypes';
import api from '../../hooks/api';

interface BrowserProfile {
  id: string;
  name: string;
  description: string;
  isActive: boolean;
}

interface TerminalProfile {
  id: string;
  name: string;
  description: string;
  isActive?: boolean;
}

interface ToolTestModalProps {
  tool: MCPTool | null;
  isOpen: boolean;
  onClose: () => void;
  onExecuteTool: (tool: MCPTool, parameters: Record<string, any>, browserProfileId?: string, terminalProfileId?: string) => Promise<any>;
  chatId?: string; // Optional chat context for variable substitution
}

export function ToolTestModal({
  tool,
  isOpen,
  onClose,
  onExecuteTool,
  chatId,
}: ToolTestModalProps) {
  const [parameters, setParameters] = useState<Record<string, any>>({});
  const [result, setResult] = useState<any>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfile[]>([]);
  const [terminalProfiles, setTerminalProfiles] = useState<TerminalProfile[]>([]);
  const [selectedBrowserProfile, setSelectedBrowserProfile] = useState<string>('');
  const [selectedTerminalProfile, setSelectedTerminalProfile] = useState<string>('');
  const [loadingProfiles, setLoadingProfiles] = useState(false);

  // Get chat context for variable substitution
  const { chats } = useChatStateStore();
  const chat = chatId ? chats.find(c => c.id === chatId) : undefined;
  const { substituteVariables, hasVariables } = useVariableSubstitution(chat);

  // Load browser and terminal profiles
  useEffect(() => {
    if (isOpen) {
      loadProfiles();
    }
  }, [isOpen]);

  const loadProfiles = async () => {
    setLoadingProfiles(true);
    try {
      // Load browser profiles
      const browserData = await api.call({
        method: 'GET',
        path: '/browser-profiles'
      });
      setBrowserProfiles(browserData.profiles || []);

      // Load terminal profiles
      const terminalData = await api.call({
        method: 'GET',
        path: '/terminals/profiles'
      });
      setTerminalProfiles(terminalData.profiles || []);

      // Set default selections to active profiles if available
      const activeBrowser = browserData.profiles?.find((p: BrowserProfile) => p.isActive);
      if (activeBrowser) {
        setSelectedBrowserProfile(activeBrowser.id);
      }

      const activeTerminal = terminalData.profiles?.find((p: TerminalProfile) => p.isActive);
      if (activeTerminal) {
        setSelectedTerminalProfile(activeTerminal.id);
      }
    } catch (err) {
      console.error('Failed to load profiles:', err);
    } finally {
      setLoadingProfiles(false);
    }
  };

  // Generate example parameters based on tool schema
  const getExampleParameters = (tool: MCPTool): Record<string, any> => {
    if (!tool.inputSchema?.properties) return {};

    const examples: Record<string, any> = {};

    switch (tool.id) {
      case 'google_calendar_list':
        return {
          calendarId: 'primary',
          timeMin: new Date().toISOString(),
          timeMax: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          maxResults: 10,
        };
      case 'google_drive_list':
        return {
          search: 'presentation',
          maxResults: 10,
        };
      case 'google_gmail_list':
        return {
          query: 'from:me',
          maxResults: 10,
        };
      case 'google_gmail_send':
        return {
          to: 'example@example.com',
          subject: 'Test email',
          body: 'This is a test email from the tool test interface.',
        };
      case 'google_find_contact':
        return {
          query: 'John',
          pageSize: 5,
        };
      default:
        // Generate basic examples based on schema
        Object.entries(tool.inputSchema.properties).forEach(([key, schema]: [string, any]) => {
          if (schema.type === 'string') {
            examples[key] = schema.description?.includes('email')
              ? 'example@example.com'
              : 'example value';
          } else if (schema.type === 'number') {
            examples[key] = 10;
          } else if (schema.type === 'boolean') {
            examples[key] = true;
          }
        });
    }

    return examples;
  };

  React.useEffect(() => {
    if (tool && isOpen) {
      const exampleParams = getExampleParameters(tool);
      setParameters(exampleParams);
      setResult(null);
      setError(null);
    }
  }, [tool, isOpen]);

  const isToolBrowserRelated = (tool: MCPTool): boolean => {
    return tool.category === 'browser' ||
           tool.providerId?.includes('browser') ||
           tool.name.includes('browse') ||
           tool.id.includes('browse');
  };

  const isToolTerminalRelated = (tool: MCPTool): boolean => {
    return tool.category === 'terminal' ||
           tool.providerId?.includes('terminal') ||
           tool.name.includes('terminal') ||
           tool.id.includes('terminal') ||
           tool.name.includes('execute');
  };

  const handleExecute = async () => {
    if (!tool) return;

    setIsExecuting(true);
    setError(null);

    try {
      const result = await onExecuteTool(
        tool,
        parameters,
        selectedBrowserProfile || undefined,
        selectedTerminalProfile || undefined
      );
      setResult(result);
    } catch (err: any) {
      setError(err.message || 'Failed to execute tool');
    } finally {
      setIsExecuting(false);
    }
  };

  const updateParameter = (key: string, value: any) => {
    setParameters(prev => ({ ...prev, [key]: value }));
  };

  if (!isOpen || !tool) return null;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 rounded-lg max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200 dark:border-gray-700">
          <div>
            <h2 className="text-xl font-semibold">Test Tool</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">{tool.name}</p>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-md transition-colors">
            <X size={20} />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Left side: Tool info and parameters */}
            <div className="space-y-6">
              {/* Tool Card */}
              <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 bg-gray-50 dark:bg-gray-800">
                <h3 className="font-semibold mb-2">Tool Information</h3>
                <div className="text-sm space-y-2">
                  <div>
                    <strong>Name:</strong> {tool.name}
                  </div>
                  <div>
                    <strong>Category:</strong> {tool.category}
                  </div>
                  <div>
                    <strong>Provider:</strong> {tool.providerId}
                  </div>
                  {tool.description && (
                    <div>
                      <strong>Description:</strong> {tool.description}
                    </div>
                  )}
                </div>
              </div>

              {/* Profile Selection */}
              {(isToolBrowserRelated(tool) || isToolTerminalRelated(tool)) && (
                <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 bg-gray-50 dark:bg-gray-800">
                  <h3 className="font-semibold mb-3">Profile Selection</h3>
                  <div className="space-y-4">
                    {isToolBrowserRelated(tool) && (
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                          <Globe size={16} className="inline mr-1" />
                          Browser Profile
                        </label>
                        <select
                          value={selectedBrowserProfile}
                          onChange={(e) => setSelectedBrowserProfile(e.target.value)}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                          disabled={loadingProfiles}
                        >
                          <option value="">Default Browser Profile</option>
                          {browserProfiles.map((profile) => (
                            <option key={profile.id} value={profile.id}>
                              {profile.name} {profile.isActive ? '(Active)' : ''}
                            </option>
                          ))}
                        </select>
                        {selectedBrowserProfile && (
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            {browserProfiles.find(p => p.id === selectedBrowserProfile)?.description}
                          </p>
                        )}
                      </div>
                    )}

                    {isToolTerminalRelated(tool) && (
                      <div>
                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                          <Terminal size={16} className="inline mr-1" />
                          Terminal Profile
                        </label>
                        <select
                          value={selectedTerminalProfile}
                          onChange={(e) => setSelectedTerminalProfile(e.target.value)}
                          className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                          disabled={loadingProfiles}
                        >
                          <option value="">Default Terminal Profile</option>
                          {terminalProfiles.map((profile) => (
                            <option key={profile.id} value={profile.id}>
                              {profile.name} {profile.isActive ? '(Active)' : ''}
                            </option>
                          ))}
                        </select>
                        {selectedTerminalProfile && (
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            {terminalProfiles.find(p => p.id === selectedTerminalProfile)?.description}
                          </p>
                        )}
                      </div>
                    )}

                    {loadingProfiles && (
                      <div className="text-sm text-gray-600 dark:text-gray-400 flex items-center">
                        <div className="animate-spin h-4 w-4 border-2 border-gray-300 dark:border-gray-600 border-t-gray-600 dark:border-t-gray-300 rounded-full mr-2"></div>
                        Loading profiles...
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Parameters */}
              <div>
                <h3 className="font-semibold mb-3">Parameters</h3>
                <div className="space-y-3">
                  {tool.inputSchema?.properties ? (
                    Object.entries(tool.inputSchema.properties).map(
                      ([key, schema]: [string, any]) => (
                        <div key={key} className="space-y-1">
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                            {key}
                            {tool.inputSchema?.required?.includes(key) && (
                              <span className="text-red-500 ml-1">*</span>
                            )}
                          </label>
                          <div className="relative">
                            <input
                              type={schema.type === 'number' ? 'number' : 'text'}
                              value={parameters[key] || ''}
                              onChange={e =>
                                updateParameter(
                                  key,
                                  schema.type === 'number' ? Number(e.target.value) : e.target.value
                                )
                              }
                              placeholder={schema.description || `Enter ${key}`}
                              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                            />
                            {/* Show variable substitution preview if value contains variables */}
                            {typeof parameters[key] === 'string' &&
                              hasVariables(parameters[key]) && (
                                <div className="mt-1 px-2 py-1 bg-blue-50 dark:bg-blue-900/50 border border-blue-200 dark:border-blue-800 rounded text-xs text-blue-700 dark:text-blue-300">
                                  <span className="font-medium">Preview:</span>{' '}
                                  {substituteVariables(parameters[key])}
                                </div>
                              )}
                          </div>
                          {schema.description && (
                            <p className="text-xs text-gray-500 dark:text-gray-400">{schema.description}</p>
                          )}
                        </div>
                      )
                    )
                  ) : (
                    <p className="text-sm text-gray-600 dark:text-gray-400">No parameters required</p>
                  )}
                </div>

                <button
                  onClick={handleExecute}
                  disabled={isExecuting}
                  className="mt-4 inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white rounded-md text-sm font-medium transition-colors"
                >
                  {isExecuting ? (
                    <>
                      <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        ></circle>
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
                        ></path>
                      </svg>
                      Executing...
                    </>
                  ) : (
                    <>
                      <Play size={16} />
                      Execute Tool
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Right side: Results */}
            <div className="space-y-4">
              <h3 className="font-semibold">Results</h3>

              {error && (
                <div className="border border-red-200 dark:border-red-800 rounded-lg p-4 bg-red-50 dark:bg-red-900/50">
                  <div className="flex items-center gap-2 text-red-800 dark:text-red-300 font-medium mb-2">
                    <Code size={16} />
                    Error
                  </div>
                  <pre className="text-sm text-red-700 dark:text-red-300 whitespace-pre-wrap">{error}</pre>
                </div>
              )}

              {result && (
                <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 bg-gray-50 dark:bg-gray-800">
                  <div className="flex items-center gap-2 text-gray-800 dark:text-gray-200 font-medium mb-2">
                    <Code size={16} />
                    Response
                  </div>
                  <pre className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap overflow-auto max-h-96">
                    {(() => {
                      // Apply variable substitution recursively to the result
                      const substituteResultVariables = (data: any): any => {
                        if (typeof data === 'string' && hasVariables(data)) {
                          return substituteVariables(data);
                        }
                        if (Array.isArray(data)) {
                          return data.map(item => substituteResultVariables(item));
                        }
                        if (data && typeof data === 'object') {
                          const substituted = { ...data };
                          for (const [key, value] of Object.entries(substituted)) {
                            substituted[key] = substituteResultVariables(value);
                          }
                          return substituted;
                        }
                        return data;
                      };

                      const processedResult = substituteResultVariables(result);
                      return typeof processedResult === 'string'
                        ? processedResult
                        : JSON.stringify(processedResult, null, 2);
                    })()}
                  </pre>
                </div>
              )}

              {!result && !error && !isExecuting && (
                <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-8 bg-gray-50 dark:bg-gray-800 text-center">
                  <Code size={24} className="mx-auto text-gray-400 dark:text-gray-500 mb-2" />
                  <p className="text-gray-600 dark:text-gray-400">Execute the tool to see results here</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
