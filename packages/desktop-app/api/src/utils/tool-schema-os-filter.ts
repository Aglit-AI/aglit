import { ExtendedJSONSchema } from '@aglit-ai/types';

const ACTION_OS_EXTENSION_KEY = 'x_aglit_ai_action_os';
const ACTION_PRESENTATION_EXTENSION_KEY = 'x_aglit_ai_action_presentation';

type OsActionMap = Record<string, string[]>;

const normalizeOs = (value: string): string => value.toLowerCase();

const isObject = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const filterActionEnum = (schema: Record<string, any>, os: string) => {
  const actionSchema = schema?.properties?.action;
  if (!isObject(actionSchema)) {
    return;
  }
  const actionEnum = actionSchema.enum;
  const actionMap = actionSchema[ACTION_OS_EXTENSION_KEY] as OsActionMap | undefined;
  if (!Array.isArray(actionEnum) || !actionMap || !isObject(actionMap)) {
    return;
  }

  const normalizedOs = normalizeOs(os);
  const filtered = actionEnum.filter((action: unknown) => {
    if (typeof action !== 'string') {
      return true;
    }
    const allowed = actionMap[action];
    if (!Array.isArray(allowed)) {
      return true;
    }
    return allowed.map(normalizeOs).includes(normalizedOs);
  });

  actionSchema.enum = filtered;
};

const walkSchema = (schema: Record<string, any>, os: string) => {
  filterActionEnum(schema, os);

  if (schema.properties && isObject(schema.properties)) {
    for (const value of Object.values(schema.properties)) {
      if (isObject(value)) {
        walkSchema(value, os);
      } else if (Array.isArray(value)) {
        value.forEach(item => {
          if (isObject(item)) {
            walkSchema(item, os);
          }
        });
      }
    }
  }

  const variants = ['oneOf', 'anyOf', 'allOf'] as const;
  for (const key of variants) {
    if (Array.isArray(schema[key])) {
      schema[key].forEach((entry: unknown) => {
        if (isObject(entry)) {
          walkSchema(entry, os);
        }
      });
    }
  }

  if (schema.items && isObject(schema.items)) {
    walkSchema(schema.items, os);
  }
};

export const filterSchemaActionsForOs = (
  schema: ExtendedJSONSchema | undefined,
  os: string
): ExtendedJSONSchema => {
  const clonedSchema: ExtendedJSONSchema = schema
    ? (JSON.parse(JSON.stringify(schema)) as ExtendedJSONSchema)
    : ({ type: 'object' } as ExtendedJSONSchema);

  if (!isObject(clonedSchema)) {
    return clonedSchema;
  }

  walkSchema(clonedSchema, os);
  return clonedSchema;
};

export const ACTION_OS_EXTENSION = ACTION_OS_EXTENSION_KEY;
export const ACTION_PRESENTATION_EXTENSION = ACTION_PRESENTATION_EXTENSION_KEY;
