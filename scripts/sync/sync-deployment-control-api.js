#!/usr/bin/env node
// Private supervisor control stays separate from public/remote proxy clients.
const fs = require('node:fs');
const path = require('node:path');
const { default: openapiTS, astToString } = require('./types-tooling.cjs').load('openapi-typescript');
const root = path.resolve(__dirname, '../..');
async function main() {
  const schema = new URL('file://' + path.join(root, 'packages/types/schema/deployment-control.openapi.yaml'));
  const output = path.join(root, 'packages/types/src/generated/deployment-control-api.ts');
  const content = '/** Generated from deployment-control.openapi.yaml. Do not edit directly. */\n' + astToString(await openapiTS(schema));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8') !== content) fs.writeFileSync(output, content);
  console.log('Private deployment control contract generated.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
