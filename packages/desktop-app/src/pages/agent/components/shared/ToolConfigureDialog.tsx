import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentTool, AgentToolContext } from '@aglit-ai/types';
import { AlertCircle, Code2, Lock, Shield, Tag, X } from 'lucide-react';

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
  defaultRequireApproval?: boolean;
  defaultRequireReason?: boolean;
}

type TabType = 'schema' | 'approval';

export function ToolConfigureDialog({
  isOpen,
  onClose,
  tool,
  toolContext,
  onToolContextChange,
  onSave,
  availableDelegationAgents = [],
  currentAgentId,
  defaultRequireApproval = false,
  defaultRequireReason = false,
}: ToolConfigureDialogProps) {
  const [activeTab, setActiveTab] = useState<TabType>('schema');
  const [localToolContext, setLocalToolContext] = useState<AgentToolContext>({});
  const [schemaText, setSchemaText] = useState('');
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [approvalRequired, setApprovalRequired] = useState<boolean>(defaultRequireApproval);
  const [reasonRequired, setReasonRequired] = useState<boolean>(defaultRequireReason);
  const [reasonText, setReasonText] = useState<string>('');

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

        const orderedTargets = updatedTargetsRaw.sort((a, b) => a.name.localeCompare(b.name));

        const updatedMetadata = buildDelegateMetadata(prev.toolMetadata, orderedTargets);

        return {
          ...prev,
          delegateTargets: orderedTargets,
          toolMetadata: updatedMetadata,
        };
      });
    },
    [buildDelegateMetadata, currentAgentId]
  );

  const createMetadataSkeleton = useCallback(
    (existing?: AgentTool | null): AgentTool | undefined => {
      if (existing) {
        return deepClone(existing);
      }

      if (toolContext.toolMetadata) {
        return deepClone(toolContext.toolMetadata);
      }

      if (!tool) {
        return undefined;
      }

      return {
        id: tool.id,
        name: tool.name || tool.id,
        description: tool.description || '',
        providerId: tool.providerId,
        category: tool.category,
        inputSchema: tool.inputSchema ? deepClone(tool.inputSchema) : undefined,
        outputSchema: tool.outputSchema ? deepClone(tool.outputSchema) : undefined,
        security: tool.security ? deepClone(tool.security) : undefined,
      };
    },
    [deepClone, toolContext.toolMetadata, tool]
  );

  const applySchemaToContext = useCallback(
    (schema: Record<string, unknown> | undefined) => {
      setLocalToolContext(prev => {
        const metadata = createMetadataSkeleton(prev.toolMetadata);

        if (!metadata) {
          return prev;
        }

        if (schema) {
          metadata.inputSchema = schema;
        } else if (metadata.inputSchema) {
          delete metadata.inputSchema;
        }

        return {
          ...prev,
          toolMetadata: metadata,
        };
      });
    },
    [createMetadataSkeleton]
  );

  const initializeState = useCallback(() => {
    if (!tool) {
      setLocalToolContext({});
      setSchemaText('');
      setSchemaError(null);
      setApprovalRequired(defaultRequireApproval);
      setReasonRequired(defaultRequireReason);
      setReasonText('');
      return;
    }

    const defaultCategory =
      tool.providerId ||
      (Array.isArray(tool.categories) && tool.categories.length > 0 ? tool.categories[0] : '');
    const delegationTargets = deriveExistingDelegationTargets();

    const contextApproval =
      typeof toolContext.x_aglit_ai_requires_approval === 'boolean'
        ? toolContext.x_aglit_ai_requires_approval
        : undefined;
    const approvalFlag = contextApproval !== undefined ? contextApproval : defaultRequireApproval;

    const contextReason = toolContext.x_aglit_ai_tool_reason;
    const reasonFlag =
      typeof contextReason === 'string'
        ? true
        : contextReason === true
          ? true
          : defaultRequireReason && approvalFlag;
    const reasonValue = typeof contextReason === 'string' ? contextReason : '';

    const metadataSource = toolContext.toolMetadata
      ? deepClone(toolContext.toolMetadata)
      : undefined;

    const schemaSource =
      metadataSource?.inputSchema ?? tool.inputSchema ?? toolContext.toolMetadata?.inputSchema;

    const initialAutoExecute = toolContext.autoExecute ?? !approvalFlag;

    setLocalToolContext({
      customDescription: toolContext.customDescription || '',
      autoExecute: initialAutoExecute,
      toolMetadata: metadataSource,
      fixedInputs: toolContext.fixedInputs || {},
      tags: Array.isArray(toolContext.tags) ? [...toolContext.tags] : [],
      category: toolContext.category || defaultCategory,
      delegateTargets: delegationTargets,
    });

    setSchemaText(schemaSource ? JSON.stringify(schemaSource, null, 2) : '');
    setSchemaError(null);
    setApprovalRequired(approvalFlag);
    setReasonRequired(reasonFlag);
    setReasonText(reasonValue);
    setActiveTab('schema');
  }, [
    tool,
    toolContext,
    defaultRequireApproval,
    defaultRequireReason,
    deriveExistingDelegationTargets,
    deepClone,
  ]);

  useEffect(() => {
    if (isOpen) {
      initializeState();
    }
  }, [isOpen, initializeState]);

  const handleSchemaBlur = useCallback(() => {
    const raw = schemaText.trim();
    if (!raw) {
      setSchemaError(null);
      applySchemaToContext(undefined);
      return;
    }

    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      setSchemaError(null);
      applySchemaToContext(parsed);
    } catch (error) {
      void error;
      setSchemaError('Input schema must be valid JSON.');
    }
  }, [schemaText, applySchemaToContext]);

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
      const next = { ...prev.fixedInputs };
      delete next[key];
      return {
        ...prev,
        fixedInputs: next,
      };
    });
  };

  const handleAddTag = (tag: string) => {
    const value = tag.trim();
    if (!value) {
      return;
    }

    setLocalToolContext(prev => {
      const tags = prev.tags || [];
      if (tags.includes(value)) {
        return prev;
      }
      return {
        ...prev,
        tags: [...tags, value],
      };
    });
  };

  const handleRemoveTag = (index: number) => {
    setLocalToolContext(prev => ({
      ...prev,
      tags: prev.tags?.filter((_, i) => i !== index) || [],
    }));
  };

  const inputSchema = tool?.inputSchema;
  const fixedInputs = localToolContext.fixedInputs || {};

  const handleApprovalToggle = useCallback(() => {
    setApprovalRequired(prev => {
      const next = !prev;
      setLocalToolContext(context => ({
        ...context,
        autoExecute: !next,
      }));
      if (!next) {
        setReasonRequired(false);
        setReasonText('');
      }
      return next;
    });
  }, []);

  const handleReasonToggle = useCallback(() => {
    if (!approvalRequired) {
      return;
    }
    if (reasonRequired) {
      setReasonRequired(false);
      setReasonText('');
      return;
    }
    setReasonRequired(true);
    setReasonText(reasonText.trim() || 'This tool needs approval because…');
  }, [approvalRequired, reasonRequired, reasonText]);

  const renderSchemaTab = () => (
    <div className="space-y-6">
      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-sky-700 dark:text-sky-300">Tool Guidance</h3>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Provide supplemental instructions or categorization to help the model decide when to use
            this tool.
          </p>
        </div>

        <textarea
          value={localToolContext.customDescription || ''}
          onChange={event =>
            setLocalToolContext(prev => ({
              ...prev,
              customDescription: event.target.value,
            }))
          }
          rows={3}
          className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-300 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:ring-neutral-600"
          placeholder="Describe how the agent should use this tool…"
        />

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Category
            </label>
            <input
              type="text"
              value={localToolContext.category || ''}
              onChange={event =>
                setLocalToolContext(prev => ({
                  ...prev,
                  category: event.target.value,
                }))
              }
              className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-300 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:ring-neutral-600"
              placeholder={tool?.providerId || 'Category…'}
            />
          </div>
          <div>
            <label className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              <Tag size={12} className="text-sky-500" />
              Tags
            </label>
            <input
              type="text"
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleAddTag(event.currentTarget.value);
                  event.currentTarget.value = '';
                }
              }}
              className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-300 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:ring-neutral-600"
              placeholder="Press Enter to add tag"
            />
            {localToolContext.tags && localToolContext.tags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {localToolContext.tags.map((tag, index) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-1 text-xs text-sky-700 dark:border-sky-600/70 dark:bg-sky-900/30 dark:text-sky-200"
                  >
                    {tag}
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(index)}
                      className="rounded-full p-0.5 text-sky-500 hover:bg-sky-100 hover:text-sky-700 dark:hover:bg-sky-800"
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {isDelegateTool && (
        <section className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/80 p-4 dark:border-sky-600/60 dark:bg-sky-900/30">
          <div>
            <h3 className="text-sm font-semibold text-sky-700 dark:text-sky-200">
              Delegate Targets
            </h3>
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              Choose which agents this tool can delegate work to. The selected order determines the
              attempted sequence.
            </p>
          </div>

          {delegateOptions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-sky-200 px-3 py-6 text-center text-sm text-sky-700/80 dark:border-sky-600/70 dark:text-sky-200">
              No additional agents are available for delegation yet.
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
                    className={`flex items-start gap-3 rounded-lg border px-3 py-2 transition-colors ${
                      isSelected
                        ? 'border-sky-400 bg-white shadow-sm dark:border-sky-600 dark:bg-sky-900/40'
                        : 'border-sky-200 bg-white/70 hover:border-sky-300 dark:border-sky-700 dark:bg-sky-900/10 dark:hover:border-sky-600'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4 rounded border-sky-300 text-sky-600 focus:ring-sky-400 dark:border-sky-600 dark:bg-sky-900"
                      checked={isSelected}
                      onChange={() => handleDelegateTargetToggle(option)}
                      disabled={!isSelected && isCurrentAgent}
                    />
                    <div className="text-sm text-neutral-800 dark:text-neutral-100">
                      {option.name}
                      {isCurrentAgent && !isSelected && (
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">
                          The current agent cannot be added as a delegation target.
                        </p>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          {localToolContext.delegateTargets && localToolContext.delegateTargets.length > 0 && (
            <div className="pt-2 text-xs text-neutral-500 dark:text-neutral-400">
              Execution order:{' '}
              {localToolContext.delegateTargets.map(target => target.name).join(' → ')}
            </div>
          )}
        </section>
      )}

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Code2 size={16} className="text-sky-500" />
          <h3 className="text-sm font-semibold text-sky-700 dark:text-sky-300">
            Input Schema Override
          </h3>
        </div>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          Provide a JSON schema to refine or replace the default parameters for this tool. Leave
          blank to fall back to the provider's schema.
        </p>
        <textarea
          value={schemaText}
          onChange={event => setSchemaText(event.target.value)}
          onBlur={handleSchemaBlur}
          rows={12}
          spellCheck={false}
          className="w-full rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 font-mono text-xs text-neutral-800 shadow-inner focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-300 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100 dark:focus:ring-neutral-600"
          placeholder={`{
  "type": "object",
  "properties": {
    "example": {
      "type": "string"
    }
  }
}`}
        />
        {schemaError && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-900/20 dark:text-rose-200">
            <AlertCircle size={14} />
            {schemaError}
          </div>
        )}
      </section>

      {inputSchema && inputSchema.properties && Object.keys(inputSchema.properties).length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Lock size={14} className="text-neutral-500 dark:text-neutral-400" />
            <h3 className="text-sm font-medium text-neutral-900 dark:text-neutral-50">
              Fixed Inputs
            </h3>
          </div>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Pin parameters to specific values when this agent calls the tool.
          </p>
          <div className="space-y-4">
            {Object.entries(inputSchema.properties).map(
              ([paramKey, paramSchema]: [string, any]) => {
                const isFixed = Object.prototype.hasOwnProperty.call(fixedInputs, paramKey);
                const rawValue = fixedInputs[paramKey];
                const currentValue =
                  typeof rawValue === 'object' && rawValue !== null
                    ? JSON.stringify(rawValue)
                    : String(rawValue ?? '');

                return (
                  <div
                    key={paramKey}
                    className="rounded-lg border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-700 dark:bg-neutral-900"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                          {paramKey}
                        </span>
                        {inputSchema.required?.includes(paramKey) && (
                          <span className="rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-red-600 dark:border-red-900/60 dark:bg-red-900/30 dark:text-red-200">
                            Required
                          </span>
                        )}
                        {isFixed && (
                          <span className="rounded-full border border-neutral-300 bg-neutral-100 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-neutral-600 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                            Locked
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (isFixed) {
                            handleRemoveFixedInput(paramKey);
                          } else {
                            handleFixedInputChange(paramKey, '');
                          }
                        }}
                        className="rounded-full border border-neutral-300 px-3 py-1 text-xs font-medium text-neutral-700 transition-colors hover:border-neutral-400 hover:bg-neutral-100 dark:border-neutral-600 dark:text-neutral-200 dark:hover:border-neutral-500 dark:hover:bg-neutral-800"
                      >
                        {isFixed ? 'Remove lock' : 'Lock value'}
                      </button>
                    </div>
                    {paramSchema.description && (
                      <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
                        {paramSchema.description}
                      </p>
                    )}
                    {isFixed && (
                      <div className="mt-3">
                        {paramSchema.type === 'boolean' ? (
                          <select
                            value={currentValue.toString()}
                            onChange={event =>
                              handleFixedInputChange(paramKey, event.target.value === 'true')
                            }
                            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-300 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:ring-neutral-600"
                          >
                            <option value="false">false</option>
                            <option value="true">true</option>
                          </select>
                        ) : paramSchema.type === 'number' ? (
                          <input
                            type="number"
                            value={currentValue}
                            onChange={event =>
                              handleFixedInputChange(
                                paramKey,
                                Number.isNaN(Number(event.target.value))
                                  ? 0
                                  : Number(event.target.value)
                              )
                            }
                            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-300 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:ring-neutral-600"
                            placeholder="Number value…"
                          />
                        ) : paramSchema.enum ? (
                          <select
                            value={currentValue}
                            onChange={event => handleFixedInputChange(paramKey, event.target.value)}
                            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-300 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:ring-neutral-600"
                          >
                            <option value="">Select value…</option>
                            {paramSchema.enum.map((option: any) => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <textarea
                            value={currentValue}
                            onChange={event => handleFixedInputChange(paramKey, event.target.value)}
                            rows={3}
                            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-300 dark:border-neutral-600 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:ring-neutral-600"
                            placeholder="Fixed value…"
                          />
                        )}
                      </div>
                    )}
                  </div>
                );
              }
            )}
          </div>
        </section>
      )}
    </div>
  );

  const renderApprovalTab = () => (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-sky-700 dark:text-sky-300">
              Require manual approval
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Pause execution and request user approval before this tool runs.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={approvalRequired}
            onClick={handleApprovalToggle}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
              approvalRequired
                ? 'bg-sky-600 text-white shadow-sm dark:bg-sky-500'
                : 'bg-neutral-300 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                approvalRequired ? 'translate-x-5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div
          className={`rounded-lg border px-3 py-3 transition ${
            approvalRequired
              ? 'border-sky-200 bg-sky-50/80 dark:border-sky-600/60 dark:bg-sky-900/30'
              : 'border-dashed border-neutral-300 bg-transparent dark:border-neutral-700'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-sky-700 dark:text-sky-200">
                Collect a reason
              </p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Ask the model to justify why the tool is needed. This message is shown in approval
                dialogs.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={reasonRequired}
              aria-disabled={!approvalRequired}
              onClick={handleReasonToggle}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
                !approvalRequired
                  ? 'cursor-not-allowed bg-neutral-200 text-neutral-500 dark:bg-neutral-700 dark:text-neutral-400'
                  : reasonRequired
                    ? 'bg-sky-600 text-white shadow-sm dark:bg-sky-500'
                    : 'bg-neutral-300 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                  reasonRequired ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <textarea
            value={reasonText}
            onChange={event => setReasonText(event.target.value)}
            disabled={!approvalRequired || !reasonRequired}
            rows={4}
            className="mt-3 w-full rounded-lg border border-sky-200 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm transition focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-200 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 dark:border-sky-600/60 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:ring-sky-500/40 dark:disabled:border-neutral-700 dark:disabled:bg-neutral-800"
            placeholder="Explain what kind of justification the model should provide…"
          />
        </div>
      </section>
    </div>
  );

  const handleSave = () => {
    const raw = schemaText.trim();
    let parsedSchema: Record<string, unknown> | undefined;

    if (raw) {
      try {
        parsedSchema = JSON.parse(raw) as Record<string, unknown>;
        setSchemaError(null);
      } catch (error) {
        void error;
        setSchemaError('Input schema must be valid JSON.');
        setActiveTab('schema');
        return;
      }
    }

    const metadata = createMetadataSkeleton(localToolContext.toolMetadata);
    if (metadata) {
      if (parsedSchema) {
        metadata.inputSchema = parsedSchema;
      } else {
        delete metadata.inputSchema;
      }
    }

    const nextContext: AgentToolContext = {
      ...localToolContext,
      toolMetadata: metadata,
    };

    nextContext.autoExecute = !approvalRequired;

    if (approvalRequired) {
      nextContext.x_aglit_ai_requires_approval = true;
      if (reasonRequired) {
        nextContext.x_aglit_ai_tool_reason = reasonText.trim() || 'required';
      } else {
        delete nextContext.x_aglit_ai_tool_reason;
      }
    } else {
      delete nextContext.x_aglit_ai_requires_approval;
      delete nextContext.x_aglit_ai_tool_reason;
    }

    setLocalToolContext(nextContext);
    onToolContextChange(nextContext);
    onSave();
  };

  const handleReset = () => {
    initializeState();
  };

  const tabs = [
    {
      id: 'schema' as TabType,
      name: 'Input Schema',
      icon: <Code2 size={14} className="text-sky-500" />,
    },
    {
      id: 'approval' as TabType,
      name: 'Approval',
      icon: <Shield size={14} className="text-sky-500" />,
    },
  ];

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
          <div className="mb-6 space-y-2">
            {tool.description && (
              <p className="text-sm text-neutral-600 dark:text-neutral-400">{tool.description}</p>
            )}
            <p className="text-xs text-neutral-400 dark:text-neutral-500">
              Provider: {tool.providerId || 'custom'} · ID: {tool.id}
            </p>
          </div>

          <div className="border-b border-neutral-200 dark:border-neutral-700 -mx-6 mb-6">
            <nav className="flex space-x-8 px-6">
              {tabs.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 border-b-2 py-4 text-sm font-medium transition ${
                    activeTab === tab.id
                      ? 'border-sky-500 text-sky-600 dark:border-sky-400 dark:text-sky-200'
                      : 'border-transparent text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200'
                  }`}
                >
                  {tab.icon}
                  {tab.name}
                </button>
              ))}
            </nav>
          </div>

          <div className="max-h-[420px] space-y-4 overflow-y-auto pr-1">
            {activeTab === 'schema' ? renderSchemaTab() : renderApprovalTab()}
          </div>

          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center justify-center rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 transition hover:border-neutral-400 hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:border-neutral-600 dark:hover:bg-neutral-800"
            >
              Reset to saved
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center justify-center rounded-lg border border-transparent px-4 py-2 text-sm font-medium text-neutral-600 transition hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                Cancel
              </button>
              <GradientButton variant="primary" onClick={handleSave}>
                Save changes
              </GradientButton>
            </div>
          </div>
        </>
      )}
    </Dialog>
  );
}
