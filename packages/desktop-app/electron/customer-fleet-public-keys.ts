import fs from 'node:fs';
import path from 'node:path';
import { createPublicKey } from 'node:crypto';

// Public exclusion inventory in the signed bundle; never a fleet private key,
// customer credential, runtime environment fallback or renderer-supplied policy.
export function readCustomerFleetPublicKeys(): readonly string[] {
  const file = path.join(process.resourcesPath, 'customer-fleet-public-keys.json');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024)
    throw new Error('Signed inference exclusion inventory unavailable');
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'kind,publicKeys' || value.kind !== 'aglit-fleet-public-key-exclusions-v1' ||
      !Array.isArray(value.publicKeys) || value.publicKeys.length < 1 || value.publicKeys.length > 100)
    throw new Error('Signed inference exclusion inventory unavailable');
  const keys = value.publicKeys.map((item: unknown) => {
    if (typeof item !== 'string' || item.length > 16384 || !item.startsWith('-----BEGIN PUBLIC KEY-----'))
      throw new Error('Invalid public exclusion key');
    const key = createPublicKey(item);
    if (key.asymmetricKeyType !== 'rsa') throw new Error('Invalid public exclusion key');
    return key.export({ type: 'spki', format: 'pem' }).toString();
  });
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate public exclusion key');
  return Object.freeze(keys);
}
