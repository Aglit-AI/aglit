'use strict';
const schema = require('./original-mac-host-custody.schema.json');
const namespace = 'aglit-original-host-custody-v1';
const fail = () => { throw Error('Closed original host custody contract required'); };
function parse(name, input) {
  const definition = schema.$defs[name];
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).sort().join(',') !== [...definition.required].sort().join(',')) return fail();
  const result = {};
  for (const key of definition.required) {
    const rule = definition.properties[key], value = input[key];
    if (rule.$ref) result[key] = parse(rule.$ref.split('/').at(-1), value);
    else {
      if (rule.const !== undefined && value !== rule.const ||
          rule.type === 'string' && (typeof value !== 'string' ||
            rule.pattern && !new RegExp(rule.pattern).test(value) ||
            rule.minLength !== undefined && value.length < rule.minLength ||
            rule.maxLength !== undefined && value.length > rule.maxLength) ||
          rule.type === 'integer' && (!Number.isSafeInteger(value) || value < rule.minimum ||
            rule.maximum !== undefined && value > rule.maximum)) return fail();
      result[key] = value;
    }
  }
  if (name === 'request' && result.expiresAt - result.createdAt !== 90000) return fail();
  return Object.freeze(result);
}
const canonical = (name, value) => Buffer.from(JSON.stringify(parse(name, value)) + '\n');
module.exports = {parse, canonical, namespace};
