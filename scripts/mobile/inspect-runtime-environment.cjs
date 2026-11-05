#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

// Inspect the compiled public configuration, rather than trusting the export
// process's environment: Metro can reuse a transform from a different cohort.
const [bundlePath, platform, expectedOrigin, expectedEnvironment] = process.argv.slice(2);
if (process.argv.length !== 6 || !['android', 'ios'].includes(platform) ||
    !['development', 'production'].includes(expectedEnvironment)) {
  throw new Error('Usage: inspect-runtime-environment.cjs BUNDLE android|ios HTTPS_ORIGIN development|production');
}
const origin = new URL(expectedOrigin);
if (origin.protocol !== 'https:' || origin.origin !== expectedOrigin) throw new Error('Expected HTTPS origin required');
if (fs.statSync(bundlePath).size > 64 * 1024 * 1024) throw new Error('Bundle exceeds inspection limit');
const source = ts.createSourceFile(bundlePath, fs.readFileSync(bundlePath, 'utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
if (source.parseDiagnostics.length) throw new Error('JavaScript bundle required; inspect before compiling Hermes bytecode');
const candidates = source.statements.flatMap(statement => {
  if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression) ||
      statement.expression.expression.getText(source) !== '__d') return [];
  const factory = statement.expression.arguments[0];
  if (!factory || !ts.isFunctionExpression(factory)) return [];
  const text = factory.getText(source);
  return text.includes('"resolvePublicRuntimeEnvironment"') && text.includes('REMOTE_ACCESS_API_URL') ? [text] : [];
});
if (candidates.length !== 1) throw new Error('Exactly one compiled public runtime configuration module required');
const keys = ['ENVIRONMENT', 'API_BASE_URL', 'REMOTE_ACCESS_API_URL', 'DOMAIN', 'REMOTE_SURFACE_HOST_URL'];
const result = vm.runInNewContext(`
  const exports = {}, module = { exports };
  const unavailable = () => { throw new Error('Public configuration must have no runtime dependencies'); };
  (${candidates[0]})(null, unavailable, unavailable, unavailable, module, exports, []);
  JSON.stringify(Object.fromEntries(${JSON.stringify(keys)}.map(key =>
    [key, exports.resolvePublicRuntimeEnvironment(key, ${JSON.stringify(platform)})])));
`, Object.create(null), { timeout: 1000 });
const values = JSON.parse(result);
for (const [key, expected] of Object.entries({
  ENVIRONMENT: expectedEnvironment,
  API_BASE_URL: expectedOrigin + '/api',
  REMOTE_ACCESS_API_URL: expectedOrigin + '/remote-access/api',
  REMOTE_SURFACE_HOST_URL: expectedOrigin,
})) {
  if (values[key] !== expected) throw new Error(`Compiled ${key} does not match the admitted environment`);
}
console.log(JSON.stringify({ platform, ...values }));
