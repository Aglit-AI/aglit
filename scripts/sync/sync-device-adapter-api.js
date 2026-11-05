#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
async function main() {
  const { default: openapiTS, astToString } = await import('openapi-typescript');
  const root = path.resolve(__dirname, '../..');
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'packages/types/schema/device-adapter.openapi.yaml'), 'utf8'));
  const output = path.join(root, 'packages/types/src/generated/device-adapter-api.ts');
  fs.writeFileSync(output, '/** Generated from device-adapter.openapi.yaml. Do not edit. */\n' + astToString(await openapiTS(schema)));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
