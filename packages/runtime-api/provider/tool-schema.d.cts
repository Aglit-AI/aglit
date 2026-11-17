import type { ExtendedJSONSchema } from '@aglit-ai/types';
export interface FrameworkParamOptions {
  reasonDescription?: string;
  requireAll?: boolean;
  requiredParams?: string[];
  includeApprovalRequest?: boolean;
}
type ObjectSchemaWithProperties = ExtendedJSONSchema & { properties: NonNullable<ExtendedJSONSchema['properties']> };
export function exposeMcpUnionProperties(schema: ExtendedJSONSchema): ExtendedJSONSchema;
export function addOptionalReasonToSchema(schema: ExtendedJSONSchema | undefined, customDescription?: string): ObjectSchemaWithProperties;
export function enforceReasonRequirementOnSchema(schema: ExtendedJSONSchema | undefined, customDescription?: string): ObjectSchemaWithProperties;
export function addFrameworkParamsToSchema(schema: ExtendedJSONSchema | undefined, options?: FrameworkParamOptions): ObjectSchemaWithProperties;
export function exactActionSchema(actions: string[], schemas: Record<string, Record<string, unknown>>, decorate: (schema: ExtendedJSONSchema) => ExtendedJSONSchema): ExtendedJSONSchema;
export function projectModelFacingToolSchema(options: {
  inputSchema?: ExtendedJSONSchema;
  actions?: string[];
  actionInputSchemas?: Record<string, Record<string, unknown>>;
  frameworkParams?: FrameworkParamOptions;
}): ExtendedJSONSchema;
