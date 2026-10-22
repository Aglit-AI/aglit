'use strict';

const schema = require('./control-schema.generated.json');

// Deliberately limited to the closed, flat action schemas above. This is also
// enforced on the host, where a compromised worker cannot bypass admission.
function validateControl(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected a control object');
  const variant = schema.oneOf.find(entry => {
    const action = entry.properties.action;
    return action.const === input.action || action.enum?.includes(input.action);
  });
  if (!variant || variant.required.some(key => !Object.hasOwn(input, key)) ||
      Object.keys(input).some(key => !Object.hasOwn(variant.properties, key))) {
    throw Error('Unsupported action, missing field or unknown control input');
  }
  for (const [key, value] of Object.entries(input)) {
    const rule = variant.properties[key];
    if ((rule.const !== undefined && value !== rule.const) ||
        (rule.enum && !rule.enum.includes(value)) ||
        (rule.type === 'integer' && (!Number.isSafeInteger(value) || value < rule.minimum || value > rule.maximum)) ||
        (rule.type === 'string' && (typeof value !== 'string' || value.length < rule.minLength || value.length > rule.maxLength))) {
      throw Error('Invalid control field: ' + key);
    }
  }
  return input;
}

const MAX_FRAME_BYTES = 48 * 1024 * 1024;
function readFrames(stream, receive, fail) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES) { fail(Error('Relay frame too large')); return; }
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      try { receive(JSON.parse(line)); } catch { fail(Error('Invalid relay frame')); return; }
    }
  });
}

const computerSchema = require('./computer-schema.generated.json');
function validateComputer(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected a computer tool input');
  const rule = computerSchema.oneOf.find(entry => entry.properties.action.const === input.action);
  if (!rule || rule.required.some(key => !Object.hasOwn(input, key)) ||
      Object.keys(input).some(key => !Object.hasOwn(rule.properties, key))) throw Error('Unsupported computer action or unknown input');
  for (const [key, value] of Object.entries(input)) {
    const property = rule.properties[key];
    if ((property.type === 'string' && (typeof value !== 'string' || value.length < (property.minLength ?? 0) || value.length > (property.maxLength ?? 32000) || (property.pattern && !new RegExp(property.pattern).test(value)))) ||
        (property.type === 'integer' && (!Number.isInteger(value) || value < property.minimum || value > property.maximum))) throw Error('Invalid computer input: ' + key);
  }
  if (input.action === 'execute' && (!input.code.trim() || !input.title.trim())) throw Error('Code and title must not be blank');
  return input;
}

module.exports = { computerSchema, validateComputer, schema, validateControl, readFrames, MAX_FRAME_BYTES };
