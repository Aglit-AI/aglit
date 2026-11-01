/** Shared projection used by OAuth adapters and LiteLLM. Preserve every action alternative. */
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
const failure = () => new Error('Invalid function tool schema');
function objectToolParameters(schema, depth = 0) {
  const value = object(schema);
  if (!value || depth > 32) throw failure();
  const result = { ...value, ...(value.type === undefined ? { type: 'object' } : {}) };
  for (const key of ['oneOf', 'anyOf', 'allOf']) {
    if (value[key] === undefined) continue;
    if (!Array.isArray(value[key]) || value[key].length > 512) throw failure();
    result[key] = value[key].map(branch => objectToolParameters(branch, depth + 1));
  }
  if (depth === 0) {
    const constraints = Array.isArray(result.allOf) ? [...result.allOf] : [];
    const union = result.oneOf ?? result.anyOf;
    if (Array.isArray(union) && union.length && union.every(branch =>
      object(branch)?.additionalProperties === false && object(object(branch)?.properties))) {
      const declared = object(result.properties) ?? {}, alternatives = new Map();
      for (const branch of union) for (const [name, property] of Object.entries(object(branch).properties)) {
        const values = alternatives.get(name) ?? [];
        if (!values.some(value => JSON.stringify(value) === JSON.stringify(property))) values.push(property);
        alternatives.set(name, values);
      }
      // Some providers expose only root properties to their model. Keep the
      // original action union as a constraint, and also describe its fields.
      const properties = { ...declared };
      for (const [name, values] of alternatives) if (!Object.hasOwn(properties, name)) {
        properties[name] = values.length === 1 ? values[0] : values.every(value => typeof object(value)?.const === 'string')
          ? { type: 'string', enum: values.map(value => object(value).const) } : { anyOf: values };
      }
      if (result.additionalProperties === false && Object.keys(properties).some(name => !Object.hasOwn(declared, name)))
        constraints.push({ properties: declared, additionalProperties: false });
      result.properties = properties;
      const common = Array.isArray(object(union[0])?.required) ? (object(union[0]).required)
        .filter(name => union.every(branch => Array.isArray(object(branch)?.required) && (object(branch).required).includes(name))) : [];
      if (common.length) result.required = [...new Set([...(Array.isArray(result.required) ? result.required : []), ...common])];
    }
    for (const key of ['oneOf', 'anyOf']) {
      if (result[key] === undefined) continue;
      constraints.push({ [key]: result[key] }); delete result[key];
    }
    if (constraints.length) result.allOf = constraints;
  }
  return result;
}

module.exports = { objectToolParameters };
