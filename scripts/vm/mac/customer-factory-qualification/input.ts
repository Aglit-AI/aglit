import schema from './input.schema.json';
import sharedAdminSchema from './input-shared-admin-v1.schema.json';
import sharedAdminSource from '../../../../packages/host-app/electron/customer-mac-factory-consumer-v3.schema.json';
import sourceSchema from '../../../../packages/desktop-app/electron/customer-mac-factory-consumer.schema.json';
import { parseFactoryJson, validateCustomerMacFactorySourceValue,
  type CustomerMacFactoryMaterial } from '../../../../packages/desktop-app/electron/customer-mac-factory-contract';
import { customerTartLifetimeSchemaSha256 } from '../../../../packages/desktop-app/electron/customer-tart-lifetime';

type Rule = Parameters<typeof validateCustomerMacFactorySourceValue>[1];
// Fixed imported families only. Input kind chooses a closed grammar, never
// an owner, runtime authority, filesystem schema or qualified catalog.
function sourceRule(rule: unknown, source: typeof sourceSchema | typeof sharedAdminSource,
  prefix: string, depth = 0): Rule {
  if (depth > 32 || !rule || typeof rule !== 'object' || Array.isArray(rule))
    throw new Error('Invalid qualification source schema');
  const r = rule as { $ref?: unknown; properties?: Record<string, unknown>;
    allOf?: unknown[]; anyOf?: unknown[]; if?: unknown; then?: unknown; not?: unknown };
  if (r.$ref !== undefined) {
    if (Object.keys(rule).length !== 1 || typeof r.$ref !== 'string')
      throw new Error('Unknown qualification source reference');
    let resolved: unknown;
    if (/^#\/\$defs\/[A-Za-z]+$/.test(r.$ref))
      resolved = (source.$defs as Record<string, unknown>)[r.$ref.slice(8)];
    else {
      if (!r.$ref.startsWith(prefix + '#/')) throw new Error('Unknown qualification source reference');
      const pointer = r.$ref.slice(prefix.length + 1);
      if (!/^\/(?:properties\/(?:tartVersion|factorySourceCommit|workerProtocolSchemaSha256|image|transportHelperSha256|desktopPayload|lifetimeHelper|archive\/properties\/(?:sha256|bytes))|\$defs\/factoryManifest)$/.test(pointer))
        throw new Error('Unknown qualification source reference');
      resolved = pointer.slice(1).split('/').reduce<unknown>((object, key) =>
        object && typeof object === 'object' ? (object as Record<string, unknown>)[key] : undefined, source);
    }
    return sourceRule(resolved, source, prefix, depth + 1);
  }
  const nested = (child: unknown) => sourceRule(child, source, prefix, depth + 1);
  return { ...rule,
    ...(r.properties ? { properties: Object.fromEntries(Object.entries(r.properties).map(([key, child]) => [key, nested(child)])) } : {}),
    ...(r.allOf ? { allOf: r.allOf.map(nested) } : {}), ...(r.anyOf ? { anyOf: r.anyOf.map(nested) } : {}),
    ...(r.if ? { if: nested(r.if) } : {}), ...(r.then ? { then: nested(r.then) } : {}), ...(r.not ? { not: nested(r.not) } : {}) } as Rule;
}
const admittedRule = sourceRule(schema, sourceSchema,
  '../../../../packages/desktop-app/electron/customer-mac-factory-consumer.schema.json');
const sharedAdminRule = sourceRule(sharedAdminSchema, sharedAdminSource,
  '../../../../packages/host-app/electron/customer-mac-factory-consumer-v3.schema.json');
export function parseCustomerMacFactoryQualificationInput(raw: string): CustomerMacFactoryMaterial {
  const value = parseFactoryJson(raw);
  const sharedAdmin = Boolean(value && typeof value === 'object' &&
    (value as { kind?: unknown }).kind === 'aglit-customer-mac-shared-admin-qualification-input-v1');
  validateCustomerMacFactorySourceValue(value, sharedAdmin ? sharedAdminRule : admittedRule);
  const input = value as CustomerMacFactoryMaterial & { kind: string };
  if (input.manifest.workerSourceCommit !== input.factorySourceCommit ||
      input.manifest.workerSchemaSha256 !== input.workerProtocolSchemaSha256 ||
      input.lifetimeHelper?.schemaSha256 !== customerTartLifetimeSchemaSha256 ||
      input.lifetimeHelper.sourceCommit !== 'c490f59fd567142521139ca924c79d10cf6fdaf6')
    throw new Error('Qualification factory source differs from its native manifest');
  const { kind: _kind, ...material } = input;
  return Object.freeze({ ...material, archive: Object.freeze({ ...material.archive }),
    image: Object.freeze({ ...material.image }), manifest: Object.freeze({ ...material.manifest }),
    desktopPayload: Object.freeze({ ...material.desktopPayload }), lifetimeHelper: Object.freeze({ ...material.lifetimeHelper! }) });
}
