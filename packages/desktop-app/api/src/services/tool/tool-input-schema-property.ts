import { getToolActionInputSchema, getToolSchema } from '@aglit-ai/types';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const toolInputDeclaresProperty = (
  toolName: string,
  propertyName: string,
  action?: unknown
): boolean => {
  const normalizedAction = typeof action === 'string' ? action.trim() : '';
  const inputSchema =
    (normalizedAction ? getToolActionInputSchema(toolName, normalizedAction) : undefined) ??
    getToolSchema(toolName)?.inputSchema;
  if (!isRecord(inputSchema)) {
    return false;
  }
  const properties = isRecord(inputSchema.properties) ? inputSchema.properties : null;
  return Boolean(properties && Object.prototype.hasOwnProperty.call(properties, propertyName));
};
