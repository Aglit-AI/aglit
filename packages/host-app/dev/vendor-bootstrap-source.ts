import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

/** A signed helper from an older checkout cannot prove this checkout's bootstrap. */
export function assertDevelopmentVendorBootstrapSource(resources: string) {
  const root=path.resolve(__dirname,'../../..');
  const manifest=JSON.parse(fs.readFileSync(path.join(resources,'customer-vendor-bootstrap.json'),'utf8'));
  const files=['scripts/vm/mac/customer-vendor-bootstrap-native.swift','scripts/vm/mac/customer-vendor-bootstrap.swift','scripts/vm/mac/customer-vendor-bootstrap.schema.json'];
  if(manifest.kind!=='aglit-customer-vendor-bootstrap-native-v1'||!manifest.sourceHashes||
    files.some(file=>manifest.sourceHashes[file]!==createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex')))
    throw Error('Development bootstrap helper is out of date; rebuild it through the native Pipeline producer before fresh setup.');
}
