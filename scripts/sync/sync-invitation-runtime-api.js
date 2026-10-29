#!/usr/bin/env node
// Private contracts are generated separately so this capability stays out of public proxy clients.
const fs = require('node:fs');
const path = require('node:path');
const { default: openapiTS, astToString } = require('./types-tooling.cjs').load('openapi-typescript');
const root = path.resolve(__dirname, '../..');
async function main() {
  const schema = new URL(
    'file://' + path.join(root, 'packages/types/schema/invitation-runtime.openapi.yaml')
  );
  const output = path.join(root, 'packages/types/src/generated/invitation-runtime-api.ts');
  const content =
    '/** Generated from invitation-runtime.openapi.yaml. Do not edit directly. */\n' +
    astToString(await openapiTS(schema));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8') !== content)
    fs.writeFileSync(output, content);
  console.log('Private invitation runtime contract generated.');
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
