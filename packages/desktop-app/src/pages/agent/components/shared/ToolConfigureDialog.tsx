import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentTool, AgentToolContext } from '@aglit-ai/types';
import { Lock, Settings as SettingsIcon, Shield, Tag, User, X } from 'lucide-react';

import { Dialog } from '../../../../components/Dialog';
import { GradientButton } from '../../../../components/GradientButton';
import { MCPTool } from '../../../../types/toolTypes';

interface ToolConfigureDialogProps {
  isOpen: boolean;
  onClose: () => void;
  tool: MCPTool | null;
  toolContext: AgentToolContext;
  onToolContextChange: (context: Partial<AgentToolContext>) => void;
  onSave: () => void;
  availableDelegationAgents?: Array<{ id: string; name: string }>;
  currentAgentId?: string;
}

type TabType = 'context' | 'fixed-inputs' | 'setup';

export function ToolConfigureDialog({
  isOpen,
  onClose,
  tool,
  toolContext,
  onToolContextChange,
  onSave,
  availableDelegationAgents = [],
  currentAgentId,
}: ToolConfigureDialogProps) {
  const [activeTab, setActiveTab] = useState<TabType>('context');
  const [localToolContext, setLocalToolContext] = useState<AgentToolContext>({});

  const isDelegateTool = tool?.id === 'delegate' || tool?.name === 'delegate';

  const deepClone = useCallback(<T,>(value: T): T => {
    if (value === undefined || value === null) {
      return value;
    }

    try {
      return JSON.parse(JSON.stringify(value)) as T;
    } catch {
      return value;
    }
  }, []);

  const deriveExistingDelegationTargets = useCallback((): Array<{ id: string; name: string }> => {
    if (toolContext.delegateTargets && toolContext.delegateTargets.length > 0) {
      return toolContext.delegateTargets.map(target => ({ ...target }));
    }

    const metadataSchema = toolContext.toolMetadata?.inputSchema ?? tool?.inputSchema;
    const properties =
      metadataSchema && typeof metadataSchema === 'object' && 'properties' in metadataSchema
        ? ((metadataSchema as any).properties ?? {})
        : {};

    const idEnum = Array.isArray(properties?.targetAgentId?.enum)
      ? properties.targetAgentId.enum
      : [];
    const nameEnum = Array.isArray(properties?.targetAgentName?.enum)
      ? properties.targetAgentName.enum
      : [];

    if (idEnum.length > 0) {
      return idEnum.map((id: string, index: number) => ({
        id,
        name:
          typeof nameEnum[index] === 'string' && nameEnum[index]
            ? nameEnum[index]
            : availableDelegationAgents.find(agent => agent.id === id)?.name || id,
      }));
    }

    const defaultId =
      typeof properties?.targetAgentId?.default === 'string'
        ? properties.targetAgentId.default
        : undefined;

    if (defaultId) {
      const defaultName =
        typeof properties?.targetAgentName?.default === 'string'
          ? properties.targetAgentName.default
          : availableDelegationAgents.find(agent => agent.id === defaultId)?.name || defaultId;

      return [{ id: defaultId, name: defaultName }];
    }

    return [];
  }, [availableDelegationAgents, toolContext.delegateTargets, toolContext.toolMetadata, tool]);

  const delegateOptions = useMemo(() => {
    const optionMap = new Map<string, { id: string; name: string }>();

    availableDelegationAgents.forEach(agent => {
      optionMap.set(agent.id, agent);
    });

    deriveExistingDelegationTargets().forEach(target => {
      if (!optionMap.has(target.id)) {
        optionMap.set(target.id, target);
      }
    });

    (localToolContext.delegateTargets || []).forEach(target => {
      if (!optionMap.has(target.id)) {
        optionMap.set(target.id, target);
      }
    });

    return Array.from(optionMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [
    availableDelegationAgents,
    deriveExistingDelegationTargets,
    localToolContext.delegateTargets,
  ]);

  const buildDelegateMetadata = useCallback(
    (
      currentMetadata: AgentTool | undefined,
      targets: Array<{ id: string; name: string }>
    ): AgentTool | undefined => {
      const baseMetadata = deepClone(
        currentMetadata ??
          toolContext.toolMetadata ??
          (tool
            ? {
                id: tool.id,
                name: tool.name || tool.id,
                description: tool.description || '',
                providerId: tool.providerId,
                category: tool.category,
                inputSchema: tool.inputSchema ? deepClone(tool.inputSchema) : undefined,
                outputSchema: tool.outputSchema ? deepClone(tool.outputSchema) : undefined,
                security: tool.security ? deepClone(tool.security) : undefined,
              }
            : undefined)
      ) as AgentTool | undefined;

      if (!baseMetadata) {
        return undefined;
      }

      const inputSchema = deepClone(baseMetadata.inputSchema) || { type: 'object', properties: {} };
      const properties = {
        ...(((inputSchema as any).properties as Record<string, any>) || {}),
      };
      const idValues = targets.map(target => target.id);
      const nameValues = targets.map(target => target.name);

      const buildProperty = (key: 'targetAgentId' | 'targetAgentName', values: string[]) => {
        const fallbackProperty = deepClone(
          ((toolContext.toolMetadata?.inputSchema?.properties as any) ?? {})[key] ||
            ((tool?.inputSchema?.properties as any) ?? {})[key] ||
            {}
        );
        const existingProperty = deepClone(properties[key] ?? {});
        const baseProperty = { ...fallbackProperty, ...existingProperty };

        if (values.length > 0) {
          return {
            ...baseProperty,
            enum: values,
            default: values[0],
          };
        }

        return baseProperty;
      };

      properties.targetAgentId = buildProperty('targetAgentId', idValues);
      properties.targetAgentName = buildProperty('targetAgentName', nameValues);

      const nextInputSchema = {
        ...inputSchema,
        properties,
      } as any;

      baseMetadata.inputSchema = nextInputSchema;
      return baseMetadata;
    },
    [deepClone, tool, toolContext.toolMetadata]
  );

  const handleDelegateTargetToggle = useCallback(
    (agent: { id: string; name: string }) => {
      setLocalToolContext(prev => {
        const currentTargets = prev.delegateTargets || [];
        const exists = currentTargets.some(target => target.id === agent.id);

        if (!exists && agent.id === currentAgentId) {
          return prev;
        }

        const updatedTargetsRaw = exists
          ? currentTargets.filter(target => target.id !== agent.id)
          : [...currentTargets, agent];

        const orderedTargets = delegateOptions.length
          ? delegateOptions
              .filter(option => updatedTargetsRaw.some(target => target.id === option.id))
              .map(option => {
                const found = updatedTargetsRaw.find(target => target.id === option.id);
                return found
                  ? { id: found.id, name: found.name }
                  : { id: option.id, name: option.name };
              })
          : updatedTargetsRaw;

        const updatedMetadata = buildDelegateMetadata(prev.toolMetadata, orderedTargets);

        return {
          ...prev,
          delegateTargets: orderedTargets,
          toolMetadata: updatedMetadata,
        };
      });
    },
    [buildDelegateMetadata, currentAgentId, delegateOptions]
  );

  // Initialize local state when tool changes
  useEffect(() => {
    if (tool) {
      // Use provider name as default category for 3P MCP tools
      const defaultCategory =
        tool.providerId ||
        (Array.isArray(tool.categories) && tool.categories.length > 0 ? tool.categories[0] : '');

      const delegationTargets = deriveExistingDelegationTargets();

      setLocalToolContext({
        customDescription: toolContext.customDescription || '',
        autoExecute: toolContext.autoExecute ?? false,
        toolMetadata: toolContext.toolMetadata,
        fixedInputs: toolContext.fixedInputs || {},
        tags: toolContext.tags || [],
        category: toolContext.category || defaultCategory,
        delegateTargets: delegationTargets,
      });
    } else {
      setLocalToolContext({});
    }
  }, [tool, toolContext, deriveExistingDelegationTargets]);

  const handleSave = () => {
    onToolContextChange(localToolContext);
    onSave();
  };

  const handleReset = () => {
    const defaultCategory =
      tool?.providerId ||
      (Array.isArray(tool?.categories) && tool?.categories?.length ? tool?.categories[0] : '');
    const delegationTargets = deriveExistingDelegationTargets();

    setLocalToolContext({
      customDescription: toolContext.customDescription || '',
      autoExecute: toolContext.autoExecute ?? false,
      toolMetadata: toolContext.toolMetadata,
      fixedInputs: toolContext.fixedInputs || {},
      tags: toolContext.tags || [],
      category: toolContext.category || defaultCategory,
      delegateTargets: delegationTargets,
    });
  };

  const tabs = [
    { id: 'context' as TabType, name: 'Context', icon: <User size={14} /> },
    { id: 'fixed-inputs' as TabType, name: 'Fixed Inputs', icon: <Lock size={14} /> },
    { id: 'setup' as TabType, name: 'Setup', icon: <SettingsIcon size={14} /> },
  ];

  const renderFixedInputsTab = () => {
    const inputSchema = tool?.inputSchema;
    const fixedInputs = localToolContext.fixedInputs || {};

    if (
      !inputSchema ||
      !inputSchema.properties ||
      Object.keys(inputSchema.properties).length === 0
    ) {
      return (
        <div className="text-center py-6">
          <Lock className="mx-auto h-12 w-12 text-neutral-400 mb-4" />
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
            No Parameters Available
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            This tool doesn't have any configurable input parameters, so fixed inputs cannot be set.
          </p>
        </div>
      );
    }

    const handleFixedInputChange = (key: string, value: any) => {
      setLocalToolContext(prev => ({
        ...prev,
        fixedInputs: {
          ...prev.fixedInputs,
          [key]: value,
        },
      }));
    };

    const handleRemoveFixedInput = (key: string) => {
      setLocalToolContext(prev => {
        const newFixedInputs = { ...prev.fixedInputs };
        delete newFixedInputs[key];
        return {
          ...prev,
          fixedInputs: newFixedInputs,
        };
      });
    };

    return (
      <div className="space-y-6">
        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
            Configure Fixed Inputs
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
            Set fixed values for tool parameters that should always use the same value for this
            agent. When a parameter is fixed, the agent won't be able to modify it during execution.
          </p>
        </div>

        <div className="space-y-4">
          {Object.entries(inputSchema.properties).map(([paramKey, paramSchema]: [string, any]) => {
            const isFixed = fixedInputs.hasOwnProperty(paramKey);
            const rawValue = fixedInputs[paramKey];
            const currentValue = typeof rawValue === 'object' && rawValue !== null ? JSON.stringify(rawValue) : String(rawValue || '');

            return (
              <div
                key={paramKey}
                className="border border-neutral-200 dark:border-neutral-700 rounded-lg p-4"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <label className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                      {paramKey}
                    </label>
                    {inputSchema.required?.includes(paramKey) && (
                      <span className="text-xs bg-red-100 dark:bg-red-900 text-red-700 dark:text-red-300 px-2 py-1 rounded">
                        Required
                      </span>
                    )}
                    {isFixed && (
                      <span className="text-xs bg-emerald-100 dark:bg-emerald-900 text-emerald-700 dark:text-emerald-300 px-2 py-1 rounded flex items-center gap-1">
                        <Lock size={10} />
                        Fixed
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => {
                      if (isFixed) {
                        handleRemoveFixedInput(paramKey);
                      } else {
                        handleFixedInputChange(paramKey, '');
                      }
                    }}
                    className={`text-xs px-3 py-1 rounded transition-colors ${
                      isFixed
                        ? 'bg-red-100 dark:bg-red-900 text-red-700 dark:text-red-300 hover:bg-red-200 dark:hover:bg-red-800'
                        : 'bg-emerald-100 dark:bg-emerald-900 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-200 dark:hover:bg-emerald-800'
                    }`}
                  >
                    {isFixed ? 'Unfix' : 'Fix Value'}
                  </button>
                </div>

                {paramSchema.description && (
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    {paramSchema.description}
                  </p>
                )}

                {isFixed && (
                  <div className="space-y-2">
                    {paramSchema.type === 'boolean' ? (
                      <select
                        value={currentValue.toString()}
                        onChange={e => handleFixedInputChange(paramKey, e.target.value === 'true')}
                        className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                      >
                        <option value="false">false</option>
                        <option value="true">true</option>
                      </select>
                    ) : paramSchema.type === 'number' ? (
                      <input
                        type="number"
                        value={currentValue}
                        onChange={e =>
                          handleFixedInputChange(paramKey, parseFloat(e.target.value) || 0)
                        }
                        className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                        placeholder="Enter number value"
                      />
                    ) : paramSchema.enum ? (
                      <select
                        value={currentValue}
                        onChange={e => handleFixedInputChange(paramKey, e.target.value)}
                        className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                      >
                        <option value="">Select value...</option>
                        {paramSchema.enum.map((option: any) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <textarea
                        value={currentValue}
                        onChange={e => handleFixedInputChange(paramKey, e.target.value)}
                        className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                        rows={3}
                        placeholder="Enter fixed value"
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {Object.keys(fixedInputs).length > 0 && (
          <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg p-4">
            <h4 className="text-sm font-medium text-emerald-900 dark:text-emerald-100 mb-2">
              Active Fixed Inputs
            </h4>
            <div className="space-y-1">
              {Object.entries(fixedInputs).map(([key, value]) => (
                <div key={key} className="text-xs text-emerald-700 dark:text-emerald-300">
                  <span className="font-mono">{key}</span>:{' '}
                  <span className="font-mono">{JSON.stringify(value)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderSetupTab = () => {
    // For now, assume no OAuth requirements since security property is removed
    const requiresAuth = false;

    return (
      <div className="space-y-6">
        <div className="text-center py-6">
          <Shield className="mx-auto h-12 w-12 text-neutral-400 mb-4" />

          {requiresAuth ? (
            <>
              <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                Authentication Required
              </h3>
              <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-6">
                This tool requires OAuth authentication to access external services.
              </p>

              {/* TODO: Add actual OAuth status checking */}
              <div className="bg-neutral-50 dark:bg-neutral-800 rounded-lg p-4 mb-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                      Google Account
                    </p>
                    <p className="text-xs text-neutral-600 dark:text-neutral-400">Not connected</p>
                  </div>
                  <GradientButton variant="primary-light" size="sm">
                    Connect
                  </GradientButton>
                </div>
              </div>
            </>
          ) : (
            <>
              <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                No Authentication Required
              </h3>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                This tool doesn't require external authentication.
              </p>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={`Configure ${tool?.name || tool?.id || 'Tool'}`}
      maxWidth="xl"
      showCloseButton={true}
    >
      {tool && (
        <>
          {/* Tool description */}
          {tool.description && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
              {tool.description}
            </p>
          )}

          {/* Tabs */}
          <div className="border-b border-neutral-200 dark:border-neutral-700 -mx-6 mb-6">
            <nav className="flex space-x-8 px-6">
              {tabs.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`py-4 px-1 border-b-2 font-medium text-sm flex items-center gap-2 transition-colors ${
                    activeTab === tab.id
                      ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                      : 'border-transparent text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-300 hover:border-neutral-300'
                  }`}
                >
                  {tab.icon}
                  {tab.name}
                </button>
              ))}
            </nav>
          </div>

          {/* Tab Content */}
          <div className="max-h-[400px] overflow-y-auto mb-6">
            {activeTab === 'context' && (
              <div className="space-y-6">
                <div>
                  <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                    Tool Context
                  </label>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    Provide additional context or instructions for this tool. This helps the AI
                    understand how to use the tool more effectively.
                  </p>
                  <textarea
                    value={localToolContext.customDescription || ''}
                    onChange={e =>
                      setLocalToolContext(prev => ({
                        ...prev,
                        customDescription: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg min-h-[120px] resize-y focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                    placeholder="Enter context or instructions for this tool..."
                  />
                </div>

                {/* Category */}
                <div>
                  <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                    Category
                  </label>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    Categorize this tool for organization. Defaults to the provider name for 3P MCP
                    tools.
                  </p>
                  <input
                    type="text"
                    value={localToolContext.category || ''}
                    onChange={e =>
                      setLocalToolContext(prev => ({
                        ...prev,
                        category: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                    placeholder={tool?.providerId || 'Enter category...'}
                  />
                </div>

                {/* Tags */}
                <div>
                  <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-2 flex items-center gap-2">
                    <Tag size={14} />
                    Tags
                  </label>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    Add tags to organize and filter tools. Press Enter to add a tag.
                  </p>

                  {/* Tag display */}
                  {localToolContext.tags && localToolContext.tags.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-3">
                      {localToolContext.tags.map((tag, index) => (
                        <span
                          key={index}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-emerald-100 dark:bg-emerald-900 text-emerald-700 dark:text-emerald-300 rounded text-xs"
                        >
                          {tag}
                          <button
                            onClick={() => {
                              setLocalToolContext(prev => ({
                                ...prev,
                                tags: prev.tags?.filter((_, i) => i !== index) || [],
                              }));
                            }}
                            className="hover:bg-emerald-200 dark:hover:bg-emerald-800 rounded-full p-0.5"
                          >
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Tag input */}
                  <input
                    type="text"
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const input = e.currentTarget;
                        const newTag = input.value.trim();
                        if (newTag && !localToolContext.tags?.includes(newTag)) {
                          setLocalToolContext(prev => ({
                            ...prev,
                            tags: [...(prev.tags || []), newTag],
                          }));
                          input.value = '';
                        }
                      }
                    }}
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                    placeholder="Type a tag and press Enter..."
                  />
                </div>

                {isDelegateTool && (
                  <div>
                    <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                      Delegation Targets
                    </label>
                    <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                      Choose which agents this agent can delegate work to. Delegations are attempted
                      in the order shown below.
                    </p>

                    {delegateOptions.length === 0 ? (
                      <div className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-4 text-sm text-neutral-600 dark:text-neutral-300">
                        No other agents are available for delegation yet. Create or enable another
                        agent to delegate tasks.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {delegateOptions.map(option => {
                          const isSelected = (localToolContext.delegateTargets || []).some(
                            target => target.id === option.id
                          );
                          const isCurrentAgent = option.id === currentAgentId;
                          return (
                            <label
                              key={option.id}
                              className={`flex items-center gap-3 rounded-lg border px-3 py-2 transition-colors ${
                                isSelected
                                  ? 'border-emerald-500/60 bg-emerald-500/10'
                                  : 'border-neutral-200 dark:border-neutral-700 hover:border-emerald-400/70 hover:bg-emerald-500/5'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleDelegateTargetToggle(option)}
                                disabled={!isSelected && isCurrentAgent}
                                className="h-4 w-4 rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500"
                              />
                              <div className="flex flex-col">
                                <span className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                                  {option.name}
                                </span>
                                {isCurrentAgent && !isSelected && (
                                  <span className="text-xs text-neutral-500 dark:text-neutral-400">
                                    Current agent cannot be added as a delegation target.
                                  </span>
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {localToolContext.delegateTargets &&
                      localToolContext.delegateTargets.length > 0 && (
                        <div className="mt-3">
                          <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300 uppercase tracking-wide">
                            Execution order
                          </span>
                          <div className="mt-2 flex flex-wrap gap-2">
                            {localToolContext.delegateTargets.map(target => (
                              <span
                                key={target.id}
                                className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                              >
                                {target.name}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'fixed-inputs' && renderFixedInputsTab()}

            {activeTab === 'setup' && renderSetupTab()}
          </div>

          {/* Footer */}
          <div className="border-t border-neutral-200 dark:border-neutral-700 -mx-6 px-6 pt-4">
            <div className="flex justify-between">
              <button
                onClick={handleReset}
                className="px-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors"
              >
                Reset
              </button>
              <GradientButton onClick={handleSave} variant="primary-light">
                Save
              </GradientButton>
            </div>
          </div>
        </>
      )}
    </Dialog>
  );
}
