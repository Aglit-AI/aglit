import type { ExtendedJSONSchema } from '@aglit-ai/types';

/** Expose union fields to MCP clients that discover parameters from root properties.
 * The original alternatives remain authoritative for action-specific validation.
 */
export function exposeMcpUnionProperties(schema: ExtendedJSONSchema): ExtendedJSONSchema {
  const union = (schema.oneOf ?? schema.anyOf) as ExtendedJSONSchema[] | undefined;
  if (!union?.length) return schema;
  const branches = union.map(exposeMcpUnionProperties);
  const fields = new Map<string, ExtendedJSONSchema[]>();
  for (const branch of branches) {
    for (const [name, property] of Object.entries(branch.properties ?? {})) {
      const variants = fields.get(name) ?? [];
      if (!variants.some(existing => JSON.stringify(existing) === JSON.stringify(property))) {
        variants.push(property);
      }
      fields.set(name, variants);
    }
  }
  const properties: NonNullable<ExtendedJSONSchema['properties']> = {};
  for (const [name, variants] of fields) {
    if (variants.length === 1) {
      properties[name] = variants[0];
    } else if (variants.every(variant => variant.const !== undefined)) {
      const type = variants[0].type;
      properties[name] = {
        ...(type && variants.every(variant => variant.type === type) ? { type } : {}),
        enum: variants.map(variant => variant.const),
      };
    } else {
      const type = variants[0].type;
      properties[name] = {
        ...(type && variants.every(variant => variant.type === type) ? { type } : {}),
        anyOf: variants,
      };
    }
  }
  const commonRequired = (branches[0].required ?? []).filter(name =>
    branches.every(branch => branch.required?.includes(name))
  );
  return {
    ...schema,
    properties: { ...properties, ...schema.properties },
    required: Array.from(new Set([...(schema.required ?? []), ...commonRequired])),
  };
}
