import { AgentToolContext } from '@aglit-ai/types';

const SYSTEM_ALWAYS_ALLOWED_ACTIONS = ['execute_tools'];

const hasOwn = (value: unknown, key: string): boolean => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  return Object.prototype.hasOwnProperty.call(value, key);
};

export const normalizeAllowedActions = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) {
    return null;
  }

  const normalized = Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim().toLowerCase())
        .filter(item => item.length > 0)
    )
  );

  return normalized;
};

export const resolveAllowedActionsFromToolContexts = (
  context: Partial<AgentToolContext> | undefined,
  defaultContext: Partial<AgentToolContext> | undefined
): string[] | null => {
  const contextAny = context as Record<string, unknown> | undefined;
  const defaultAny = defaultContext as Record<string, unknown> | undefined;

  if (
    contextAny &&
    (hasOwn(contextAny, 'allowedActions') || hasOwn(contextAny, 'yallowedActions'))
  ) {
    return normalizeAllowedActions(contextAny.allowedActions ?? contextAny.yallowedActions);
  }

  if (
    defaultAny &&
    (hasOwn(defaultAny, 'allowedActions') || hasOwn(defaultAny, 'yallowedActions'))
  ) {
    return normalizeAllowedActions(defaultAny.allowedActions ?? defaultAny.yallowedActions);
  }

  return null;
};

export const applyAlwaysAllowedActionsForTool = (
  toolId: string,
  allowedActions: string[] | null
): string[] | null => {
  if (!Array.isArray(allowedActions)) {
    return allowedActions;
  }

  const normalizedToolId = toolId.trim().toLowerCase();
  if (normalizedToolId !== 'p1_system') {
    return allowedActions;
  }

  const merged = Array.from(
    new Set([
      ...allowedActions,
      ...SYSTEM_ALWAYS_ALLOWED_ACTIONS.map(action => action.toLowerCase()),
    ])
  );
  return merged;
};

type FilterInputSchemaOptions = {
  propertiesByAction?: unknown;
};

const getActionPropertySchema = (schema: unknown): Record<string, unknown> | null => {
  if (!schema || typeof schema !== 'object') {
    return null;
  }
  const properties =
    (schema as { properties?: unknown }).properties &&
    typeof (schema as { properties?: unknown }).properties === 'object'
      ? ((schema as { properties: Record<string, unknown> }).properties as Record<string, unknown>)
      : null;
  if (!properties) {
    return null;
  }
  const actionProp = properties.action;
  if (!actionProp || typeof actionProp !== 'object') {
    return null;
  }
  return actionProp as Record<string, unknown>;
};

const filterActionSchemaInPlace = (
  schema: Record<string, unknown>,
  allowedSet: Set<string>
): boolean => {
  const actionProp = getActionPropertySchema(schema);
  if (!actionProp) {
    return true;
  }

  if (typeof actionProp.const === 'string') {
    const actionConst = actionProp.const.trim().toLowerCase();
    return allowedSet.has(actionConst);
  }

  if (Array.isArray(actionProp.enum)) {
    const filtered = actionProp.enum.filter(
      candidate => typeof candidate === 'string' && allowedSet.has(candidate.trim().toLowerCase())
    );
    if (filtered.length === 0) {
      return false;
    }
    actionProp.enum = filtered;
    if (typeof actionProp.default === 'string') {
      const normalizedDefault = actionProp.default.trim().toLowerCase();
      if (!allowedSet.has(normalizedDefault)) {
        delete actionProp.default;
      }
    }
  }

  return true;
};

const filterCompositeSchemas = (
  schema: Record<string, unknown>,
  key: 'oneOf' | 'anyOf' | 'allOf',
  allowedSet: Set<string>
): boolean => {
  const raw = schema[key];
  if (!Array.isArray(raw)) {
    return true;
  }

  const filtered = raw
    .map(item =>
      item && typeof item === 'object'
        ? filterInputSchemaByAllowedActions(item as Record<string, unknown>, Array.from(allowedSet))
        : null
    )
    .filter(Boolean) as Record<string, unknown>[];

  if (filtered.length === 0) {
    return false;
  }

  schema[key] = filtered;
  return true;
};

const normalizePropertiesByAction = (value: unknown): Record<string, Set<string>> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const normalized: Record<string, Set<string>> = {};
  for (const [rawAction, rawProperties] of Object.entries(value as Record<string, unknown>)) {
    if (typeof rawAction !== 'string') {
      continue;
    }
    const action = rawAction.trim().toLowerCase();
    if (!action) {
      continue;
    }
    if (!Array.isArray(rawProperties)) {
      continue;
    }
    const propertyNames = rawProperties
      .map(candidate => (typeof candidate === 'string' ? candidate.trim() : ''))
      .filter(Boolean);
    if (propertyNames.length === 0) {
      continue;
    }
    normalized[action] = new Set(propertyNames);
  }

  return Object.keys(normalized).length > 0 ? normalized : null;
};

const pruneSchemaPropertiesForAllowedActions = (
  schema: Record<string, unknown>,
  allowedSet: Set<string>,
  propertiesByAction: Record<string, Set<string>> | null
): void => {
  if (!propertiesByAction) {
    return;
  }

  const properties =
    schema.properties && typeof schema.properties === 'object'
      ? (schema.properties as Record<string, unknown>)
      : null;
  if (!properties) {
    return;
  }

  const relevantProperties = new Set<string>(['action']);
  let sawMappedAction = false;
  for (const action of allowedSet) {
    const mappedProperties = propertiesByAction[action];
    if (!mappedProperties) {
      continue;
    }
    sawMappedAction = true;
    for (const propertyName of mappedProperties) {
      relevantProperties.add(propertyName);
    }
  }

  if (!sawMappedAction) {
    return;
  }

  for (const propertyName of Object.keys(properties)) {
    if (!relevantProperties.has(propertyName)) {
      delete properties[propertyName];
    }
  }

  if (Array.isArray(schema.required)) {
    schema.required = schema.required.filter(
      candidate => typeof candidate === 'string' && relevantProperties.has(candidate)
    );
  }
};

export const filterInputSchemaByAllowedActions = (
  inputSchema: Record<string, unknown> | undefined,
  allowedActions: string[],
  options?: FilterInputSchemaOptions
): Record<string, unknown> | undefined => {
  if (!inputSchema) {
    return inputSchema;
  }
  const normalizedAllowedActions = Array.from(
    new Set(
      allowedActions.map(action => action.trim().toLowerCase()).filter(action => action.length > 0)
    )
  );
  const allowedSet = new Set(normalizedAllowedActions);
  if (allowedSet.size === 0) {
    return {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [] },
      },
      required: ['action'],
      additionalProperties: true,
    };
  }

  const clone = JSON.parse(JSON.stringify(inputSchema)) as Record<string, unknown>;

  if (!filterCompositeSchemas(clone, 'oneOf', allowedSet)) {
    return {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [] },
      },
      required: ['action'],
      additionalProperties: true,
    };
  }
  if (!filterCompositeSchemas(clone, 'anyOf', allowedSet)) {
    return {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [] },
      },
      required: ['action'],
      additionalProperties: true,
    };
  }
  if (!filterCompositeSchemas(clone, 'allOf', allowedSet)) {
    return {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [] },
      },
      required: ['action'],
      additionalProperties: true,
    };
  }

  if (!filterActionSchemaInPlace(clone, allowedSet)) {
    return {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [] },
      },
      required: ['action'],
      additionalProperties: true,
    };
  }

  const actionProp = getActionPropertySchema(clone);
  if (actionProp) {
    // Keep action choices explicit for LLM-facing schemas, even when source schema omits enum.
    const nextEnum = normalizedAllowedActions.filter(action => allowedSet.has(action));
    if (nextEnum.length > 0) {
      actionProp.enum = nextEnum;
      if (typeof actionProp.const === 'string') {
        delete actionProp.const;
      }
      if (typeof actionProp.default === 'string') {
        const defaultAction = actionProp.default.trim().toLowerCase();
        if (!allowedSet.has(defaultAction)) {
          delete actionProp.default;
        }
      }
      if (typeof actionProp.type !== 'string') {
        actionProp.type = 'string';
      }
    }
  }

  pruneSchemaPropertiesForAllowedActions(
    clone,
    allowedSet,
    normalizePropertiesByAction(options?.propertiesByAction)
  );

  return clone;
};

const actionNameFromBranch = (branch: unknown): string | null => {
  if (!branch || typeof branch !== 'object') {
    return null;
  }
  const properties = (branch as { properties?: { action?: unknown } }).properties;
  const action = properties?.action;
  if (!action || typeof action !== 'object') {
    return null;
  }
  const record = action as { const?: unknown; enum?: unknown };
  if (typeof record.const === 'string' && record.const.trim()) {
    return record.const.trim().toLowerCase();
  }
  if (
    Array.isArray(record.enum) &&
    record.enum.length === 1 &&
    typeof record.enum[0] === 'string'
  ) {
    return record.enum[0].trim().toLowerCase();
  }
  return null;
};

export const listSchemaActionNames = (schema: Record<string, unknown> | undefined): string[] => {
  if (!schema) {
    return [];
  }
  const mapping = (schema.discriminator as { mapping?: Record<string, unknown> } | undefined)
    ?.mapping;
  if (mapping && typeof mapping === 'object') {
    const mapped = Object.keys(mapping)
      .map(key => key.trim().toLowerCase())
      .filter(Boolean);
    if (mapped.length > 0) {
      return mapped;
    }
  }
  const oneOf = schema.oneOf;
  if (Array.isArray(oneOf) && oneOf.length > 0) {
    return Array.from(
      new Set(oneOf.map(actionNameFromBranch).filter((value): value is string => Boolean(value)))
    );
  }
  const actionProp = getActionPropertySchema(schema);
  if (actionProp && Array.isArray(actionProp.enum)) {
    return actionProp.enum
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map(value => value.trim().toLowerCase());
  }
  if (typeof actionProp?.const === 'string' && actionProp.const.trim()) {
    return [actionProp.const.trim().toLowerCase()];
  }
  return [];
};

export const unwrapSingletonActionSchema = (
  schema: Record<string, unknown> | undefined
): Record<string, unknown> | undefined => {
  if (!schema) {
    return schema;
  }
  const oneOf = schema.oneOf;
  if (Array.isArray(oneOf) && oneOf.length === 1 && oneOf[0] && typeof oneOf[0] === 'object') {
    return oneOf[0] as Record<string, unknown>;
  }
  return schema;
};

export const EXPANDED_TOOL_ACTION_SEPARATOR = '__';

export const parseExpandedToolName = (name: string): { toolId: string; action: string } | null => {
  const separator = name.lastIndexOf(EXPANDED_TOOL_ACTION_SEPARATOR);
  if (separator <= 0) {
    return null;
  }
  const toolId = name.slice(0, separator);
  const action = name.slice(separator + EXPANDED_TOOL_ACTION_SEPARATOR.length);
  if (!toolId.startsWith('p1_') || !action) {
    return null;
  }
  return { toolId, action };
};
