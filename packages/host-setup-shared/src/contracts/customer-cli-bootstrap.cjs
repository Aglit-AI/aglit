'use strict';
const schema = require('./customer-cli-bootstrap.schema.json');
const archiveName = 'customer-cli-bootstrap.zip', descriptorName = 'customer-cli-bootstrap.json';
function parseCustomerCliBootstrap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== [...schema.required].sort().join(','))
    throw Error('Closed Host CLI bootstrap descriptor required');
  for (const [name,rule] of Object.entries(schema.properties)) {
    const field = value[name];
    if (Object.prototype.hasOwnProperty.call(rule,'const') ? field !== rule.const : rule.type === 'integer'
      ? !Number.isSafeInteger(field) || field < rule.minimum || field > rule.maximum
      : typeof field !== 'string' || !new RegExp(rule.pattern).test(field)) throw Error('Invalid Host CLI bootstrap descriptor');
  }
  return Object.freeze({...value});
}
module.exports = {parseCustomerCliBootstrap, archiveName, descriptorName};
