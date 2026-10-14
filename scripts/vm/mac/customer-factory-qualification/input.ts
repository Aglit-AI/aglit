import schema from './input.schema.json';
import sourceSchema from '../../../../packages/desktop-app/electron/customer-mac-factory-consumer.schema.json';
import { parseFactoryJson, validateCustomerMacFactorySourceValue,
  type CustomerMacFactoryMaterial } from '../../../../packages/desktop-app/electron/customer-mac-factory-contract';
import { customerTartLifetimeSchemaSha256 } from '../../../../packages/desktop-app/electron/customer-tart-lifetime';

type Rule = Parameters<typeof validateCustomerMacFactorySourceValue>[1];
const prefix = '../../../../packages/desktop-app/electron/customer-mac-factory-consumer.schema.json';
// Only these imported source rules can be resolved. No filesystem, URL or input-selected schema loading.
const references: Readonly<Record<string, unknown>> = Object.freeze({
  [prefix + '#/properties/tartVersion']: sourceSchema.properties.tartVersion,
  [prefix + '#/properties/factorySourceCommit']: sourceSchema.properties.factorySourceCommit,
  [prefix + '#/properties/workerProtocolSchemaSha256']: sourceSchema.properties.workerProtocolSchemaSha256,
  [prefix + '#/properties/archive/properties/sha256']: sourceSchema.properties.archive.properties.sha256,
  [prefix + '#/properties/archive/properties/bytes']: sourceSchema.properties.archive.properties.bytes,
  [prefix + '#/properties/image']: sourceSchema.properties.image,
  [prefix + '#/$defs/factoryManifest']: sourceSchema.$defs.factoryManifest,
  [prefix + '#/properties/transportHelperSha256']: sourceSchema.properties.transportHelperSha256,
  [prefix + '#/properties/desktopPayload']: sourceSchema.properties.desktopPayload,
  [prefix + '#/properties/lifetimeHelper']: sourceSchema.properties.lifetimeHelper,
});
function sourceRule(rule: unknown): Rule {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error('Invalid qualification source schema');
  const r = rule as { $ref?: unknown; properties?: Record<string, unknown> };
  if (r.$ref !== undefined) {
    if (Object.keys(rule).length !== 1 || typeof r.$ref !== 'string' || !Object.hasOwn(references, r.$ref))
      throw new Error('Unknown qualification source reference');
    // Internal references in this trusted worker rule remain handled by the shared source validator.
    return references[r.$ref] as Rule;
  }
  return { ...rule, ...(r.properties ? { properties: Object.fromEntries(
    Object.entries(r.properties).map(([key, child]) => [key, sourceRule(child)])) } : {}) } as Rule;
}
const admittedRule = sourceRule(schema);
export function parseCustomerMacFactoryQualificationInput(raw: string): CustomerMacFactoryMaterial {
  const value = parseFactoryJson(raw); validateCustomerMacFactorySourceValue(value, admittedRule);
  const input = value as CustomerMacFactoryMaterial & { kind: string };
  if (input.manifest.workerSourceCommit !== input.factorySourceCommit ||
      input.manifest.workerSchemaSha256 !== input.workerProtocolSchemaSha256 ||
      input.lifetimeHelper?.schemaSha256 !== customerTartLifetimeSchemaSha256 ||
      input.lifetimeHelper.sourceCommit !== '8988763d8a4b19fa0839312d2d20f02bcc7eb341')
    throw new Error('Qualification factory source differs from its native manifest');
  const { kind: _kind, ...material } = input;
  return Object.freeze({ ...material, archive: Object.freeze({ ...material.archive }),
    image: Object.freeze({ ...material.image }), manifest: Object.freeze({ ...material.manifest }),
    desktopPayload: Object.freeze({ ...material.desktopPayload }), lifetimeHelper: Object.freeze({ ...material.lifetimeHelper! }) });
}
