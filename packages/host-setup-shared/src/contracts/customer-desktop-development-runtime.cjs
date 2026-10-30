'use strict';
const schema = require('./customer-desktop-development-runtime.schema.json');
const descriptorName = 'customer-desktop-development-runtime.json';
const archiveName = 'customer-desktop-development-runtime.zip';
function parseCustomerDesktopDevelopmentRuntime(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== [...schema.required].sort().join(','))
    throw Error('Closed signed development runtime descriptor required');
  for (const [name, rule] of Object.entries(schema.properties)) {
    const field = value[name];
    if (Object.hasOwn(rule, 'const') ? field !== rule.const : rule.type === 'integer'
      ? !Number.isSafeInteger(field) || field < rule.minimum || field > rule.maximum
      : typeof field !== 'string' || !new RegExp(rule.pattern).test(field))
      throw Error('Pinned signed development runtime descriptor required');
  }
  return Object.freeze({...value});
}
module.exports = {parseCustomerDesktopDevelopmentRuntime, descriptorName, archiveName};
