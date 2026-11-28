import schema from './customer-mac-vendor-console.schema.json';

export const vendorConsoleChannels = Object.freeze({
  input: 'customer-vendor-console:input', frame: 'customer-vendor-console:frame',
  status: 'customer-vendor-console:status',
});
export const MAX_VENDOR_CONSOLE_PIXELS = 4194304;
export type VendorConsoleInput = { kind: 'ready' } | { kind: 'release' } |
  { kind: 'ack'; sequence: number } | { kind: 'pointer'; x: number; y: number; mask: number } |
  { kind: 'key'; keysym: number; down: boolean };

/** This private origin is served only by the console's ephemeral Electron session. */
export const isVendorConsoleUrl = (url: string): boolean =>
  /^https:\/\/console-[a-f0-9]{32}\.aglit\.invalid\/$/.test(url);

export function parseVendorConsoleInput(value: unknown): VendorConsoleInput {
  const denied = () => { throw new Error('Owned console input required'); };
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getOwnPropertySymbols(value).length) return denied();
  const input = value as Record<string, unknown>;
  const shape = schema.$defs.input.oneOf.find(row => row.properties.kind.const === input.kind);
  if (!shape || Object.keys(input).sort().join(',') !== shape.required.slice().sort().join(',')) return denied();
  for (const [key, rule] of Object.entries(shape.properties) as Array<[string, { const?: string; type?: string; minimum?: number; maximum?: number }]>) {
    const item = input[key];
    if (rule.const !== undefined ? item !== rule.const : rule.type === 'boolean' ? typeof item !== 'boolean' :
      typeof item !== 'number' || !Number.isSafeInteger(item) || item < rule.minimum! || item > rule.maximum!) return denied();
  }
  return input as VendorConsoleInput;
}
