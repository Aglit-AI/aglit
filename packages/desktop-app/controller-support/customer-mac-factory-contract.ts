import schema from '../../host-app/electron/customer-mac-factory-consumer.schema.json';
import sharedAdminSchema from '../../host-app/electron/customer-mac-factory-consumer-v3.schema.json';
import { isSharedAdmin, type CustomerMacCredentialPolicy } from './customer-mac-credential-policy';

type PublicObject = Record<string, unknown>;
type Rule = { type?: string; const?: unknown; enum?: unknown[]; pattern?: string; format?: string;
  minimum?: number; maximum?: number; maxLength?: number; required?: string[]; properties?: Record<string, Rule | undefined>;
  additionalProperties?: boolean; $ref?: string; allOf?: Rule[]; if?: Rule; then?: Rule; not?: Rule; anyOf?: Rule[] };
const object = (v: unknown): v is PublicObject => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const closed = () => new Error('Closed source-bound Mac factory contract required');

/** Reject duplicate JSON keys rather than letting a native output replace an earlier binding. */
export function parseFactoryJson(raw: string): unknown {
  if (Buffer.byteLength(raw) > 65536) throw closed();
  let at = 0; let depth = 0;
  const space = () => { while (/[ \t\r\n]/.test(raw[at] ?? '') && at < raw.length) at++; };
  const string = (): string => {
    const start = at++; let escaped = false;
    for (; at < raw.length; at++) {
      const c = raw[at];
      if (c === '"' && !escaped) { at++; return JSON.parse(raw.slice(start, at)) as string; }
      if (c.charCodeAt(0) < 32) throw closed();
      escaped = c === '\\' && !escaped;
    }
    throw closed();
  };
  const value = (): unknown => {
    space(); if (++depth > 16) throw closed();
    try {
      if (raw[at] === '"') return string();
      if (raw[at] === '{') {
        at++; space(); const v: PublicObject = Object.create(null); const keys = new Set<string>();
        if (raw[at] === '}') { at++; return v; }
        for (;;) {
          space(); if (raw[at] !== '"') throw closed(); const key = string();
          if (keys.has(key)) throw closed(); keys.add(key); space();
          if (raw[at++] !== ':') throw closed(); v[key] = value(); space();
          const next = raw[at++]; if (next === '}') return v; if (next !== ',') throw closed();
        }
      }
      // These closed contracts contain no arrays. JSON booleans/numbers are parsed strictly.
      const token = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(raw.slice(at));
      if (!token) throw closed(); at += token[0].length; return JSON.parse(token[0]);
    } finally { depth--; }
  };
  const result = value(); space(); if (at !== raw.length) throw closed(); return result;
}

function check(value: unknown, rule: Rule, source: { $defs: unknown } = schema): void {
  if (rule.$ref) {
    const key = /^#\/\$defs\/([A-Za-z]+)$/.exec(rule.$ref)?.[1];
    const def = key && (source.$defs as Record<string, Rule>)[key];
    if (!def) throw closed(); return check(value, def, source);
  }
  if (Object.hasOwn(rule, 'const') && value !== rule.const) throw closed();
  if (rule.enum && !rule.enum.includes(value)) throw closed();
  if (rule.type === 'object' || rule.properties || rule.required) {
    if (!object(value)) throw closed();
    if (rule.required?.some(k => !Object.hasOwn(value, k)) ||
        (rule.additionalProperties === false && Object.keys(value).some(k => !Object.hasOwn(rule.properties ?? {}, k)))) throw closed();
    for (const [key, child] of Object.entries(rule.properties ?? {})) if (Object.hasOwn(value, key)) {
      if (!child) throw closed();
      check(value[key], child, source);
    }
  }
  if (rule.type === 'string') {
    if (typeof value !== 'string' || value.includes('\0') || (rule.maxLength && value.length > rule.maxLength) ||
        (rule.pattern && !new RegExp(rule.pattern).test(value)) ||
        (rule.format === 'date-time' && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value))) throw closed();
  }
  if (rule.type === 'integer' && (!Number.isSafeInteger(value) ||
      (rule.minimum !== undefined && (value as number) < rule.minimum) ||
      (rule.maximum !== undefined && (value as number) > rule.maximum))) throw closed();
  if (rule.type === 'boolean' && typeof value !== 'boolean') throw closed();
  const matches = (r: Rule) => { try { check(value, r, source); return true; } catch { return false; } };
  for (const r of rule.allOf ?? []) check(value, r, source);
  if (rule.if && matches(rule.if) && rule.then) check(value, rule.then, source);
  if (rule.not && matches(rule.not)) throw closed();
  if (rule.anyOf && !rule.anyOf.some(matches)) throw closed();
}

/** Pure source-schema validation for separately bundled native build tooling.
 * Rules must be trusted compiled source; this does not admit any runtime owner,
 * resource path, qualification claim or customer configuration. */
export function validateCustomerMacFactorySourceValue(value: unknown, rule: Rule): void { check(value, rule); }

/** Pinned real image/worker/payload material, without any qualification assertion.
 * Only the normal qualified catalog can admit the ordinary customer create path. */
export interface CustomerMacFactoryMaterial {
  credentialPolicy?: CustomerMacCredentialPolicy;
  tartVersion: '2.32.1'; factorySourceCommit: string;
  workerProtocolSchemaSha256: string; archive: { sha256: string; bytes: number };
  transportHelperSha256: string;
  /** Legacy material remains readable; creating a new clone requires this signed owner. */
  lifetimeHelper?: { kind: 'aglit-customer-tart-lifetime-helper-v1'; sourceCommit: string; sha256: string; bytes: number; schemaSha256: string };
  desktopPayload: { sourceCommit: string; schemaSha256: string; vncHelperSha256: string; observerSha256: string; observerBytes: number };
  image: { diskSha256: string; diskBytes: number; nvramSha256: string };
  manifest: Record<string, string>;
}
export interface CustomerMacFactoryCatalog extends CustomerMacFactoryMaterial {
  kind: 'aglit-customer-mac-factory-catalog-v1' | 'aglit-customer-mac-factory-catalog-v3'; archive: CustomerMacFactoryMaterial['archive'] & { url: string };
  qualification: Record<string, string>;
}
export function validateCustomerMacFactoryRequest(raw: string): void {
  const value = parseFactoryJson(raw);
  const source = object(value) && value.kind === 'aglit-customer-mac-pristine-enrollment-v3' ? sharedAdminSchema : schema;
  check(value, (source.$defs as unknown as Record<string, Rule>).enrollmentRequest, source);
}
export function parseCustomerMacFactoryCatalog(raw: string): CustomerMacFactoryCatalog {
  const v = parseFactoryJson(raw);
  const source = object(v) && v.kind === 'aglit-customer-mac-factory-catalog-v3' ? sharedAdminSchema : schema;
  check(v, source as unknown as Rule, source);
  const catalog = v as unknown as CustomerMacFactoryCatalog;
  const url = new URL(catalog.archive.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.search ||
      !url.pathname.endsWith('.tvm') || !/^[A-Za-z0-9.-]+$/.test(url.hostname) ||
      !url.hostname.includes('.') || /^[0-9.]+$/.test(url.hostname) || /\.(?:local|internal|localhost)$/.test(url.hostname) ||
      catalog.manifest.workerSourceCommit !== catalog.factorySourceCommit ||
      catalog.manifest.workerSchemaSha256 !== catalog.workerProtocolSchemaSha256 ||
      (isSharedAdmin(catalog) && catalog.manifest.credentialPolicy !== catalog.credentialPolicy)) throw closed();
  return catalog;
}

export interface FactoryRequestBinding {
  factoryId: string; ownerVmId: string; requestNonce: string; workerSourceCommit: string;
  expectedMac: string; cloneVZIdentifierSha256: string; cloneConfigurationSha256: string; expectedSerial?: string;
}
/** Echoed host digests bind a challenge; independently observed clone files prove randomization. */
export function parseCustomerMacFactoryProof(raw: string, action: 'identify' | 'enroll' | 'status',
  catalog: CustomerMacFactoryMaterial, request: FactoryRequestBinding, clientKey?: string): PublicObject {
  const value = parseFactoryJson(raw);
  const source = isSharedAdmin(catalog) ? sharedAdminSchema : schema;
  check(value, (source.$defs as unknown as Record<string, Rule>)[action === 'identify' ? 'identity' : 'receipt'], source);
  const v = value as PublicObject;
  for (const key of ['factoryId', 'ownerVmId', 'requestNonce', 'workerSourceCommit', 'cloneVZIdentifierSha256', 'cloneConfigurationSha256'] as const)
    if (v[key] !== request[key]) throw closed();
  for (const key of ['workerSha256', 'workerSchemaSha256', 'guestAgentSourceCommit', 'guestAgentSha256',
    'factoryRecipeSha256', 'factoryVZIdentifierSha256', 'factoryConfigurationSha256'])
    if (v[key] !== catalog.manifest[key]) throw closed();
  if (v.actualMac !== request.expectedMac || v.actualMac === catalog.manifest.factoryMac ||
      (request.expectedSerial && v.actualSerial !== request.expectedSerial) ||
      (action !== 'identify' && (v.observationAction !== action ||
        (action === 'enroll' && (v.enrollmentNonce !== request.requestNonce || v.sshClientPublicKey !== clientKey))))) throw closed();
  return Object.freeze(v);
}
