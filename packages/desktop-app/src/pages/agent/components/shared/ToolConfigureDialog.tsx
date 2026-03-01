import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentTool } from '@aglit-ai/types';
import { Code2, FileText, Lock, Shield, Tag, X } from 'lucide-react';

import { Dialog } from '../../../../components/Dialog';
import { GradientButton } from '../../../../components/GradientButton';
import { useTypedTranslation } from '../../../../i18n';
import type { AgentToolContext } from '../../../../stores/agentStore';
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
  readOnly?: boolean;
}

type TabType = 'description' | 'schema' | 'approval';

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
  readOnly = false,
}: ToolConfigureDialogProps) {
  const { t } = useTypedTranslation();
  const [activeTab, setActiveTab] = useState<TabType>('description');
  const [localToolContext, setLocalToolContext] = useState<AgentToolContext>({});
  const [toolDescriptionOverride, setToolDescriptionOverride] = useState('');
  const [fieldDescriptionOverrides, setFieldDescriptionOverrides] = useState<
    Record<string, string>
  >({});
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

  const actionOptions = useMemo(() => {
    const schema = (toolContext.toolMetadata?.inputSchema ?? tool?.inputSchema) as any;
    const properties = schema?.properties ?? {};
    const candidate = properties.action ?? properties.operation;
    const enumValues = candidate?.enum;
    if (!Array.isArray(enumValues)) {
      return [];
    }
    const presentation = candidate?.x_enum_presentation as Record<string, unknown> | undefined;
    return enumValues
      .filter((value): value is string => typeof value === 'string')
      .map(value => ({
        name: value,
        label: value.replace(/_/g, ' '),
        description:
          typeof presentation?.[value] === 'string'
            ? String(presentation[value]).trim()
            : undefined,
      }));
  }, [toolContext.toolMetadata?.inputSchema, tool?.inputSchema]);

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

  const initializeState = useCallback(() => {
    if (!tool) {
      setLocalToolContext({});
      setToolDescriptionOverride('');
      setFieldDescriptionOverrides({});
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
      typeof toolContext.requires_approval === 'boolean'
        ? toolContext.requires_approval
        : undefined;
    let normalizedAutoExecute: boolean | string[] | undefined = toolContext.isReadOnly as
      | boolean
      | string[]
      | undefined;
    if (actionOptions.length > 0) {
      if (normalizedAutoExecute === true) {
        normalizedAutoExecute = actionOptions.map(option => option.name);
      } else if (normalizedAutoExecute === false || normalizedAutoExecute === undefined) {
        normalizedAutoExecute = [];
      } else if (Array.isArray(normalizedAutoExecute)) {
        normalizedAutoExecute = normalizedAutoExecute.filter(option =>
          actionOptions.some(entry => entry.name === option)
        );
      }
      if (contextApproval === true) {
        normalizedAutoExecute = [];
      } else if (contextApproval === false) {
        normalizedAutoExecute = actionOptions.map(option => option.name);
      }
    }

    const approvalFlag =
      contextApproval !== undefined
        ? contextApproval
        : actionOptions.length > 0
          ? !Array.isArray(normalizedAutoExecute) ||
            normalizedAutoExecute.length !== actionOptions.length
          : defaultRequireApproval;

    const contextReason = toolContext.reason;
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

    const isReadOnlySetting = normalizedAutoExecute ?? toolContext.isReadOnly;
    const initialAutoExecute =
      typeof isReadOnlySetting === 'boolean'
        ? isReadOnlySetting
        : Array.isArray(isReadOnlySetting)
          ? isReadOnlySetting.length > 0
          : !approvalFlag;

    // Extract description overrides from metadata
    const existingToolDesc =
      metadataSource?.description && metadataSource.description !== tool.description
        ? metadataSource.description
        : '';
    const existingFieldOverrides: Record<string, string> = {};
    const metaProps = (metadataSource?.inputSchema as any)?.properties || {};
    const toolProps = (tool.inputSchema as any)?.properties || {};
    for (const key of Object.keys(metaProps)) {
      if (
        metaProps[key]?.description &&
        metaProps[key].description !== toolProps[key]?.description
      ) {
        existingFieldOverrides[key] = metaProps[key].description;
      }
    }

    setLocalToolContext({
      customDescription: toolContext.customDescription || '',
      isReadOnly: isReadOnlySetting ?? initialAutoExecute,
      toolMetadata: metadataSource,
      fixedInputs: toolContext.fixedInputs || {},
      tags: Array.isArray(toolContext.tags) ? [...toolContext.tags] : [],
      category: toolContext.category || defaultCategory,
      delegateTargets: delegationTargets,
      sampleUtterances: Array.isArray(toolContext.sampleUtterances)
        ? [...toolContext.sampleUtterances]
        : [],
    });

    setToolDescriptionOverride(existingToolDesc);
    setFieldDescriptionOverrides(existingFieldOverrides);
    setApprovalRequired(approvalFlag);
    setReasonRequired(reasonFlag);
    setReasonText(reasonValue);
    setActiveTab('description');
  }, [
    tool,
    toolContext,
    actionOptions,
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

  const handleFieldDescriptionChange = (key: string, value: string) => {
    setFieldDescriptionOverrides(prev => {
      if (!value.trim()) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: value };
    });
  };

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

  const renderDescriptionTab = () => (
    <div className="space-y-6">
      {/* Tool Overview */}
      <section className="rounded-xl border border-blue-800/40 bg-blue-950/20 p-5">
        <div className="space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-sky-300 mb-2">
              {t('agents.toolConfigureDialog.sections.description.title')}
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              {tool?.description || t('agents.toolConfigureDialog.fallback.noDescription')}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4 pt-3 border-t border-blue-800/30">
            <div>
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {t('agents.toolConfigureDialog.labels.provider')}
              </span>
              <p className="text-sm text-slate-300 mt-0.5">
                {tool?.providerId || t('agents.toolConfigureDialog.fallback.customProvider')}
              </p>
            </div>
            <div>
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {t('agents.toolConfigureDialog.labels.toolId')}
              </span>
              <p className="text-sm text-slate-300 mt-0.5 font-mono">{tool?.id}</p>
            </div>
          </div>

          {tool?.category && (
            <div className="pt-3 border-t border-blue-800/30">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {t('agents.toolConfigureDialog.labels.category')}
              </span>
              <p className="text-sm text-slate-300 mt-0.5">{tool.category}</p>
            </div>
          )}
        </div>
      </section>

      {/* Security Information */}
      {tool?.security && (
        <section className="rounded-xl border border-amber-800/40 bg-amber-950/20 p-5">
          <div className="flex items-start gap-3">
            <Shield size={18} className="text-amber-400 mt-0.5 flex-shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-amber-300 mb-1">
                {t('agents.toolConfigureDialog.sections.security.title')}
              </h3>
              <p className="text-sm text-slate-400">
                {t('agents.toolConfigureDialog.sections.security.description')}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Input Schema Preview */}
      {tool?.inputSchema &&
        typeof tool.inputSchema === 'object' &&
        'properties' in tool.inputSchema &&
        Object.keys((tool.inputSchema as any).properties || {}).length > 0 && (
          <section className="rounded-xl border border-blue-800/40 bg-blue-950/20 p-5">
            <h3 className="text-sm font-semibold text-sky-300 mb-3">
              {t('agents.toolConfigureDialog.sections.parameters.title')}
            </h3>
            <div className="space-y-2">
              {Object.entries((tool.inputSchema as any).properties || {}).map(
                ([key, schema]: [string, any]) => (
                  <div
                    key={key}
                    className="flex items-start gap-3 rounded-lg border border-blue-800/30 bg-blue-950/30 px-3 py-2"
                  >
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-slate-200">{key}</span>
                        <span className="text-xs text-blue-400 font-mono">
                          {schema.type || t('agents.toolConfigureDialog.fallback.anyType')}
                        </span>
                        {(tool.inputSchema as any).required?.includes(key) && (
                          <span className="text-[10px] font-medium uppercase text-rose-400">
                            {t('agents.toolConfigureDialog.badges.required')}
                          </span>
                        )}
                      </div>
                      {schema.description && (
                        <p className="text-xs text-slate-400 mt-0.5">{schema.description}</p>
                      )}
                    </div>
                  </div>
                )
              )}
            </div>
          </section>
        )}
    </div>
  );

  const handleApprovalToggle = useCallback(() => {
    setApprovalRequired(prev => {
      const next = !prev;
      setLocalToolContext(context => {
        if (actionOptions.length > 0) {
          return {
            ...context,
            isReadOnly: next ? [] : actionOptions.map(option => option.name),
          };
        }
        return {
          ...context,
          isReadOnly: !next,
        };
      });
      if (!next) {
        setReasonRequired(false);
        setReasonText('');
      }
      return next;
    });
  }, [actionOptions]);

  const handleActionAutoExecuteToggle = useCallback(
    (actionName: string) => {
      setLocalToolContext(context => {
        const current = Array.isArray(context.isReadOnly)
          ? new Set(context.isReadOnly)
          : context.isReadOnly === true
            ? new Set(actionOptions.map(option => option.name))
            : new Set<string>();
        if (current.has(actionName)) {
          current.delete(actionName);
        } else {
          current.add(actionName);
        }
        const nextList = Array.from(current);
        setApprovalRequired(nextList.length !== actionOptions.length);
        return {
          ...context,
          isReadOnly: nextList,
        };
      });
    },
    [actionOptions]
  );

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
    setReasonText(
      reasonText.trim() || t('agents.toolConfigureDialog.sections.approval.defaultReason')
    );
  }, [approvalRequired, reasonRequired, reasonText, t]);

  const isReadOnlyActions = useMemo(() => {
    if (actionOptions.length === 0) {
      return new Set<string>();
    }
    if (Array.isArray(localToolContext.isReadOnly)) {
      return new Set(localToolContext.isReadOnly);
    }
    if (localToolContext.isReadOnly === true) {
      return new Set(actionOptions.map(option => option.name));
    }
    return new Set<string>();
  }, [actionOptions, localToolContext.isReadOnly]);

  const renderSchemaTab = () => (
    <div className="space-y-6">
      <section className="rounded-xl border border-blue-800/40 bg-blue-950/20 p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-sky-300">
            {t('agents.toolConfigureDialog.sections.modelGuidance.title')}
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            {t('agents.toolConfigureDialog.sections.modelGuidance.description')}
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
          readOnly={readOnly}
          className={`w-full rounded-lg border px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 ${
            readOnly
              ? 'border-blue-800/30 bg-blue-950/10 text-slate-500 cursor-not-allowed'
              : 'border-blue-700/50 bg-blue-950/40 text-slate-200 focus:border-blue-400 focus:ring-blue-500/40'
          }`}
          placeholder={t('agents.toolConfigureDialog.sections.modelGuidance.placeholder')}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
              {t('agents.toolConfigureDialog.labels.category')}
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
              readOnly={readOnly}
              className={`mt-1.5 w-full rounded-lg border px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 ${
                readOnly
                  ? 'border-blue-800/30 bg-blue-950/10 text-slate-500 cursor-not-allowed'
                  : 'border-blue-700/50 bg-blue-950/40 text-slate-200 focus:border-blue-400 focus:ring-blue-500/40'
              }`}
              placeholder={
                tool?.providerId || t('agents.toolConfigureDialog.placeholders.category')
              }
            />
          </div>
          <div>
            <label className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-slate-500">
              <Tag size={12} className="text-sky-500" />
              {t('agents.toolConfigureDialog.labels.tags')}
            </label>
            <input
              type="text"
              onKeyDown={event => {
                if (readOnly) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleAddTag(event.currentTarget.value);
                  event.currentTarget.value = '';
                }
              }}
              readOnly={readOnly}
              className={`mt-1.5 w-full rounded-lg border px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 ${
                readOnly
                  ? 'border-blue-800/30 bg-blue-950/10 text-slate-500 cursor-not-allowed'
                  : 'border-blue-700/50 bg-blue-950/40 text-slate-200 focus:border-blue-400 focus:ring-blue-500/40'
              }`}
              placeholder={t('agents.toolConfigureDialog.placeholders.tags')}
            />
            {localToolContext.tags && localToolContext.tags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {localToolContext.tags.map((tag, index) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full border border-sky-500/50 bg-sky-950/30 px-2 py-1 text-xs text-sky-300"
                  >
                    {tag}
                    <button
                      type="button"
                      onClick={() => handleRemoveTag(index)}
                      className="rounded-full p-0.5 text-sky-400 hover:bg-sky-900/50 hover:text-sky-200"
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
        <section className="rounded-xl border border-blue-800/40 bg-blue-950/20 p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-sky-300">
              {t('agents.toolConfigureDialog.sections.delegateTargets.title')}
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              {t('agents.toolConfigureDialog.sections.delegateTargets.description')}
            </p>
          </div>

          {delegateOptions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-blue-800/40 px-3 py-6 text-center text-sm text-slate-400">
              {t('agents.toolConfigureDialog.sections.delegateTargets.empty')}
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
                    className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-sky-500/50 bg-sky-950/30 shadow-sm'
                        : 'border-blue-800/40 bg-blue-950/30 hover:border-blue-600/50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 rounded border-blue-700 text-sky-500 focus:ring-sky-400 bg-blue-950/50 disabled:opacity-50 disabled:cursor-not-allowed"
                      checked={isSelected}
                      onChange={() => handleDelegateTargetToggle(option)}
                      disabled={readOnly || (!isSelected && isCurrentAgent)}
                    />
                    <div className="text-sm text-slate-200">
                      {option.name}
                      {isCurrentAgent && !isSelected && (
                        <p className="text-xs text-slate-500 mt-0.5">
                          {t(
                            'agents.toolConfigureDialog.sections.delegateTargets.currentAgentBlocked'
                          )}
                        </p>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          {localToolContext.delegateTargets && localToolContext.delegateTargets.length > 0 && (
            <div className="pt-2 border-t border-blue-800/30 text-xs text-slate-400">
              {t('agents.toolConfigureDialog.sections.delegateTargets.executionOrder')}:{' '}
              <span className="text-sky-300">
                {localToolContext.delegateTargets.map(target => target.name).join(' → ')}
              </span>
            </div>
          )}
        </section>
      )}

      <section className="rounded-xl border border-blue-800/40 bg-blue-950/20 p-5 space-y-4">
        <div>
          <div className="flex items-center gap-2">
            <Code2 size={16} className="text-sky-500" />
            <h3 className="text-sm font-semibold text-sky-300">
              {t('agents.toolConfigureDialog.sections.descriptionOverrides.title')}
            </h3>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            {t('agents.toolConfigureDialog.sections.descriptionOverrides.description')}
          </p>
        </div>

        {/* Tool description override */}
        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-500 mb-1.5">
            {t('agents.toolConfigureDialog.sections.descriptionOverrides.toolDescription')}
          </label>
          <textarea
            value={toolDescriptionOverride}
            onChange={event => setToolDescriptionOverride(event.target.value)}
            rows={2}
            readOnly={readOnly}
            className={`w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
              readOnly
                ? 'border-blue-800/30 bg-blue-950/10 text-slate-500 cursor-not-allowed'
                : 'border-blue-700/50 bg-blue-950/40 text-slate-200 focus:border-blue-400 focus:ring-blue-500/40'
            }`}
            placeholder={
              tool?.description ||
              t(
                'agents.toolConfigureDialog.sections.descriptionOverrides.toolDescriptionPlaceholder'
              )
            }
          />
        </div>

        {/* Field description overrides */}
        {tool?.inputSchema &&
          typeof tool.inputSchema === 'object' &&
          'properties' in tool.inputSchema &&
          Object.keys((tool.inputSchema as any).properties || {}).length > 0 && (
            <div className="space-y-3">
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-500">
                {t('agents.toolConfigureDialog.sections.descriptionOverrides.fieldDescriptions')}
              </label>
              {Object.entries((tool.inputSchema as any).properties || {}).map(
                ([key, schema]: [string, any]) => (
                  <div
                    key={key}
                    className="rounded-lg border border-blue-800/30 bg-blue-950/30 p-3"
                  >
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="text-sm font-medium text-slate-200">{key}</span>
                      <span className="text-xs text-blue-400 font-mono">
                        {schema.type || t('agents.toolConfigureDialog.fallback.anyType')}
                      </span>
                    </div>
                    {schema.description && (
                      <p className="text-xs text-slate-500 mb-2">
                        {t(
                          'agents.toolConfigureDialog.sections.descriptionOverrides.defaultPrefix'
                        )}{' '}
                        {schema.description}
                      </p>
                    )}
                    <input
                      type="text"
                      value={fieldDescriptionOverrides[key] || ''}
                      onChange={event => handleFieldDescriptionChange(key, event.target.value)}
                      readOnly={readOnly}
                      className={`w-full rounded-lg border px-3 py-1.5 text-sm focus:outline-none focus:ring-2 ${
                        readOnly
                          ? 'border-blue-800/30 bg-blue-950/10 text-slate-500 cursor-not-allowed'
                          : 'border-blue-700/50 bg-blue-950/40 text-slate-200 focus:border-blue-400 focus:ring-blue-500/40'
                      }`}
                      placeholder={t(
                        'agents.toolConfigureDialog.sections.descriptionOverrides.fieldDescriptionPlaceholder'
                      )}
                    />
                  </div>
                )
              )}
            </div>
          )}
      </section>

      {inputSchema && inputSchema.properties && Object.keys(inputSchema.properties).length > 0 && (
        <section className="rounded-xl border border-blue-800/40 bg-blue-950/20 p-5 space-y-4">
          <div>
            <div className="flex items-center gap-2">
              <Lock size={14} className="text-sky-500" />
              <h3 className="text-sm font-semibold text-sky-300">
                {t('agents.toolConfigureDialog.sections.fixedInputs.title')}
              </h3>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              {t('agents.toolConfigureDialog.sections.fixedInputs.description')}
            </p>
            <p className="text-xs text-amber-400/80 mt-2">
              {t('agents.toolConfigureDialog.sections.fixedInputs.templateVariablesPrefix')}{' '}
              <code className="px-1 py-0.5 rounded bg-amber-950/40 font-mono text-[11px]">
                {'${session.context.userId}'}
              </code>{' '}
              {t('agents.toolConfigureDialog.sections.fixedInputs.templateVariablesSuffix')}
            </p>
          </div>
          <div className="space-y-3">
            {Object.entries(inputSchema.properties).map(
              ([paramKey, paramSchema]: [string, any]) => {
                const rawValue = fixedInputs[paramKey];
                const currentValue =
                  typeof rawValue === 'object' && rawValue !== null
                    ? JSON.stringify(rawValue)
                    : String(rawValue ?? '');
                const hasValue = currentValue !== '' && currentValue !== 'undefined';

                return (
                  <div
                    key={paramKey}
                    className="rounded-lg border border-blue-800/30 bg-blue-950/30 p-3"
                  >
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="text-sm font-medium text-slate-200">{paramKey}</span>
                      <span className="text-xs text-blue-400 font-mono">
                        {paramSchema.type || t('agents.toolConfigureDialog.fallback.anyType')}
                      </span>
                      {inputSchema.required?.includes(paramKey) && (
                        <span className="rounded-full border border-rose-500/50 bg-rose-950/30 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-rose-300">
                          {t('agents.toolConfigureDialog.badges.required')}
                        </span>
                      )}
                      {hasValue && (
                        <span className="rounded-full border border-emerald-500/50 bg-emerald-950/30 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-300">
                          {t('agents.toolConfigureDialog.badges.fixed')}
                        </span>
                      )}
                    </div>
                    {paramSchema.description && (
                      <p className="text-xs text-slate-500 mb-2">{paramSchema.description}</p>
                    )}
                    {paramSchema.type === 'boolean' ? (
                      <select
                        value={hasValue ? currentValue : ''}
                        onChange={event => {
                          const val = event.target.value;
                          if (val === '') {
                            handleRemoveFixedInput(paramKey);
                          } else {
                            handleFixedInputChange(paramKey, val === 'true');
                          }
                        }}
                        disabled={readOnly}
                        className={`w-full rounded-lg border px-3 py-1.5 text-sm focus:outline-none focus:ring-2 ${
                          readOnly
                            ? 'border-blue-800/30 bg-blue-950/20 text-slate-500 cursor-not-allowed'
                            : 'border-blue-700/50 bg-blue-950/40 text-slate-200 focus:border-blue-400 focus:ring-blue-500/40'
                        }`}
                      >
                        <option value="">
                          {t('agents.toolConfigureDialog.sections.fixedInputs.notFixedOption')}
                        </option>
                        <option value="false">false</option>
                        <option value="true">true</option>
                      </select>
                    ) : paramSchema.type === 'number' ? (
                      <input
                        type="text"
                        value={currentValue === 'undefined' ? '' : currentValue}
                        onChange={event => {
                          const val = event.target.value.trim();
                          if (val === '') {
                            handleRemoveFixedInput(paramKey);
                          } else {
                            const num = Number(val);
                            handleFixedInputChange(paramKey, Number.isNaN(num) ? val : num);
                          }
                        }}
                        readOnly={readOnly}
                        className={`w-full rounded-lg border px-3 py-1.5 text-sm focus:outline-none focus:ring-2 ${
                          readOnly
                            ? 'border-blue-800/30 bg-blue-950/20 text-slate-500 cursor-not-allowed'
                            : 'border-blue-700/50 bg-blue-950/40 text-slate-200 focus:border-blue-400 focus:ring-blue-500/40'
                        }`}
                        placeholder={t(
                          'agents.toolConfigureDialog.sections.fixedInputs.leaveEmptyPlaceholder'
                        )}
                      />
                    ) : paramSchema.enum ? (
                      <select
                        value={currentValue}
                        onChange={event => {
                          const val = event.target.value;
                          if (val === '') {
                            handleRemoveFixedInput(paramKey);
                          } else {
                            handleFixedInputChange(paramKey, val);
                          }
                        }}
                        disabled={readOnly}
                        className={`w-full rounded-lg border px-3 py-1.5 text-sm focus:outline-none focus:ring-2 ${
                          readOnly
                            ? 'border-blue-800/30 bg-blue-950/20 text-slate-500 cursor-not-allowed'
                            : 'border-blue-700/50 bg-blue-950/40 text-slate-200 focus:border-blue-400 focus:ring-blue-500/40'
                        }`}
                      >
                        <option value="">
                          {t('agents.toolConfigureDialog.sections.fixedInputs.notFixedOption')}
                        </option>
                        {paramSchema.enum.map((option: any) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={currentValue === 'undefined' ? '' : currentValue}
                        onChange={event => {
                          const val = event.target.value;
                          if (val === '') {
                            handleRemoveFixedInput(paramKey);
                          } else {
                            handleFixedInputChange(paramKey, val);
                          }
                        }}
                        readOnly={readOnly}
                        className={`w-full rounded-lg border px-3 py-1.5 text-sm focus:outline-none focus:ring-2 ${
                          readOnly
                            ? 'border-blue-800/30 bg-blue-950/20 text-slate-500 cursor-not-allowed'
                            : 'border-blue-700/50 bg-blue-950/40 text-slate-200 focus:border-blue-400 focus:ring-blue-500/40'
                        }`}
                        placeholder={t(
                          'agents.toolConfigureDialog.sections.fixedInputs.leaveEmptyPlaceholder'
                        )}
                      />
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
      <section className="space-y-4">
        <div className="rounded-xl border border-blue-800/40 bg-blue-950/20 p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-sky-300">
                {actionOptions.length > 0
                  ? t('agents.toolConfigureDialog.sections.approval.requireAllTitle')
                  : t('agents.toolConfigureDialog.sections.approval.requireTitle')}
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                {actionOptions.length > 0
                  ? t('agents.toolConfigureDialog.sections.approval.requireAllDescription')
                  : t('agents.toolConfigureDialog.sections.approval.requireDescription')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={approvalRequired}
              onClick={readOnly ? undefined : handleApprovalToggle}
              disabled={readOnly}
              className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full border border-transparent transition ${
                readOnly
                  ? 'cursor-not-allowed opacity-50 bg-blue-900/40'
                  : approvalRequired
                    ? 'bg-sky-500 shadow-sm'
                    : 'bg-blue-900/60'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                  approvalRequired ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        </div>

        {actionOptions.length > 0 && (
          <div className="rounded-xl border border-blue-800/40 bg-blue-950/20 p-5">
            <div>
              <h3 className="text-sm font-semibold text-sky-300">
                {t('agents.toolConfigureDialog.sections.approval.actionsTitle')}
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                {t('agents.toolConfigureDialog.sections.approval.actionsDescription')}
              </p>
            </div>
            <div className="mt-4 grid gap-2">
              {actionOptions.map(option => {
                const requiresApproval = !isReadOnlyActions.has(option.name);
                return (
                  <label
                    key={option.name}
                    className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 ${
                      readOnly
                        ? 'border-blue-800/30 bg-blue-950/10 text-slate-500'
                        : 'border-blue-800/40 bg-blue-950/30 text-slate-200'
                    }`}
                  >
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium capitalize">{option.label}</span>
                        <span
                          className={`text-[10px] uppercase tracking-wide ${
                            requiresApproval ? 'text-amber-300' : 'text-slate-400'
                          }`}
                        >
                          {requiresApproval
                            ? t('agents.toolConfigureDialog.sections.approval.actionBadgeRequired')
                            : t('agents.toolConfigureDialog.sections.approval.actionBadgeAuto')}
                        </span>
                      </div>
                      {option.description && (
                        <p className="text-xs text-slate-400 mt-1">{option.description}</p>
                      )}
                    </div>
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4 accent-sky-500"
                      checked={requiresApproval}
                      onChange={
                        readOnly ? undefined : () => handleActionAutoExecuteToggle(option.name)
                      }
                      disabled={readOnly}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <div
          className={`rounded-xl border p-5 transition ${
            approvalRequired
              ? 'border-blue-800/40 bg-blue-950/20'
              : 'border-dashed border-blue-800/30 bg-blue-950/10 opacity-60'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-sky-300">
                {t('agents.toolConfigureDialog.sections.approval.reasonTitle')}
              </p>
              <p className="text-xs text-slate-400 mt-1">
                {t('agents.toolConfigureDialog.sections.approval.reasonDescription')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={reasonRequired}
              aria-disabled={!approvalRequired || readOnly}
              onClick={readOnly ? undefined : handleReasonToggle}
              disabled={readOnly}
              className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full border border-transparent transition ${
                readOnly || !approvalRequired
                  ? 'cursor-not-allowed bg-blue-900/30 opacity-50'
                  : reasonRequired
                    ? 'bg-sky-500 shadow-sm'
                    : 'bg-blue-900/60'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                  reasonRequired ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          <textarea
            value={reasonText}
            onChange={event => setReasonText(event.target.value)}
            disabled={!approvalRequired || !reasonRequired || readOnly}
            rows={4}
            className={`mt-4 w-full rounded-lg border px-3 py-2 text-sm shadow-sm transition focus:outline-none focus:ring-2 ${
              !approvalRequired || !reasonRequired || readOnly
                ? 'cursor-not-allowed border-blue-800/30 bg-blue-950/10 text-slate-500'
                : 'border-blue-700/50 bg-blue-950/40 text-slate-100 focus:border-blue-400 focus:ring-blue-500/40'
            }`}
            placeholder={t('agents.toolConfigureDialog.sections.approval.reasonPlaceholder')}
          />
        </div>
      </section>
    </div>
  );

  const handleSave = () => {
    const metadata = createMetadataSkeleton(localToolContext.toolMetadata);

    // Apply description overrides to metadata
    if (metadata) {
      // Override tool description if provided
      if (toolDescriptionOverride.trim()) {
        metadata.description = toolDescriptionOverride.trim();
      } else if (tool?.description) {
        metadata.description = tool.description;
      }

      // Apply field description overrides
      const hasFieldOverrides = Object.keys(fieldDescriptionOverrides).length > 0;
      if (hasFieldOverrides && tool?.inputSchema) {
        const baseSchema = deepClone(tool.inputSchema) as any;
        if (!baseSchema.properties) {
          baseSchema.properties = {};
        }
        for (const [key, desc] of Object.entries(fieldDescriptionOverrides)) {
          if (desc.trim() && baseSchema.properties[key]) {
            baseSchema.properties[key] = {
              ...baseSchema.properties[key],
              description: desc.trim(),
            };
          }
        }
        metadata.inputSchema = baseSchema;
      }
    }

    const nextContext: AgentToolContext = {
      ...localToolContext,
      toolMetadata: metadata,
    };

    // Preserve existing sample utterances (editing is done in ToolsTab)
    const existingUtterances = Array.isArray(localToolContext.sampleUtterances)
      ? localToolContext.sampleUtterances
      : [];
    if (existingUtterances.length > 0) {
      nextContext.sampleUtterances = existingUtterances;
    } else {
      delete nextContext.sampleUtterances;
    }

    const currentAutoExecute = localToolContext.isReadOnly;
    if (Array.isArray(currentAutoExecute)) {
      nextContext.isReadOnly = currentAutoExecute;
    } else {
      nextContext.isReadOnly = !approvalRequired;
    }

    if (approvalRequired) {
      nextContext.requires_approval = true;
      if (reasonRequired) {
        nextContext.reason = reasonText.trim() || 'required';
      } else {
        delete nextContext.reason;
      }
    } else {
      delete nextContext.requires_approval;
      delete nextContext.reason;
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
      id: 'description' as TabType,
      name: t('agents.toolConfigureDialog.tabs.overview'),
      icon: <FileText size={14} className="text-sky-500" />,
    },
    {
      id: 'schema' as TabType,
      name: t('agents.toolConfigureDialog.tabs.customization'),
      icon: <Code2 size={14} className="text-sky-500" />,
    },
    {
      id: 'approval' as TabType,
      name: t('agents.toolConfigureDialog.tabs.approval'),
      icon: <Shield size={14} className="text-sky-500" />,
    },
  ];

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('agents.toolConfigureDialog.title', {
        toolName: tool?.name || tool?.id || t('agents.toolConfigureDialog.fallback.toolName'),
      })}
      maxWidth="xl"
      showCloseButton={true}
    >
      {tool && (
        <>
          <div className="border-b border-blue-800/40 dark:border-blue-700/40 -mx-6 mb-6">
            <nav className="flex space-x-8 px-6">
              {tabs.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 border-b-2 py-4 text-sm font-medium transition ${
                    activeTab === tab.id
                      ? 'border-sky-500 text-sky-600 dark:border-sky-400 dark:text-sky-200'
                      : 'border-transparent text-slate-400 hover:text-slate-200 dark:text-neutral-400 dark:hover:text-neutral-200'
                  }`}
                >
                  {tab.icon}
                  {tab.name}
                </button>
              ))}
            </nav>
          </div>

          <div className="max-h-[420px] space-y-4 overflow-y-auto pr-1">
            {activeTab === 'description' && renderDescriptionTab()}
            {activeTab === 'schema' && renderSchemaTab()}
            {activeTab === 'approval' && renderApprovalTab()}
          </div>

          <div className="mt-6 flex flex-col gap-3 border-t border-blue-800/30 pt-6 sm:flex-row sm:items-center sm:justify-between">
            {!readOnly && (
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center justify-center rounded-lg border border-blue-700/50 px-4 py-2 text-sm font-medium text-slate-300 transition hover:border-blue-500 hover:bg-blue-950/40"
              >
                {t('agents.toolConfigureDialog.actions.resetToSaved')}
              </button>
            )}
            <div className={`flex gap-2 ${readOnly ? 'ml-auto' : ''}`}>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center justify-center rounded-lg border border-transparent px-4 py-2 text-sm font-medium text-slate-400 transition hover:bg-blue-950/40"
              >
                {readOnly
                  ? t('agents.toolConfigureDialog.actions.close')
                  : t('agents.toolConfigureDialog.actions.cancel')}
              </button>
              {!readOnly && (
                <GradientButton variant="primary" onClick={handleSave}>
                  {t('agents.toolConfigureDialog.actions.saveChanges')}
                </GradientButton>
              )}
            </div>
          </div>
        </>
      )}
    </Dialog>
  );
}
