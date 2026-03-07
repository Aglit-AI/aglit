import { AgentToolContext } from '@aglit-ai/types';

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

export const filterInputSchemaByAllowedActions = (
  inputSchema: Record<string, unknown> | undefined,
  allowedActions: string[]
): Record<string, unknown> | undefined => {
  if (!inputSchema) {
    return inputSchema;
  }
  const allowedSet = new Set(
    allowedActions.map(action => action.trim().toLowerCase()).filter(action => action.length > 0)
  );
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

  return clone;
};
