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
    // Provider function schemas require an object at the root without combiners.
    // Expose every action field here; the authoritative execution schema still
    // validates the selected action and its required fields before side effects.
    const properties = { ...(object(result.properties) ?? {}) };
    const required = new Set(Array.isArray(result.required) ? result.required : []);
    for (const key of ['allOf', 'oneOf', 'anyOf']) {
      const branches = result[key];
      if (!Array.isArray(branches)) continue;
      const alternatives = new Map();
      for (const branch of branches) {
        const projected = objectToolParameters(branch);
        for (const [name, property] of Object.entries(projected.properties ?? {})) {
          const values = alternatives.get(name) ?? [];
          if (!values.some(value => JSON.stringify(value) === JSON.stringify(property))) values.push(property);
          alternatives.set(name, values);
        }
      }
      for (const [name, values] of alternatives) {
        if (Object.hasOwn(properties, name)) continue;
        properties[name] = values.length === 1 ? values[0]
          : values.every(value => typeof object(value)?.const === 'string')
            ? { type: 'string', enum: values.map(value => value.const) } : { anyOf: values };
      }
      for (const branch of branches) for (const name of branch.required ?? []) {
        if (key === 'allOf' || branches.every(candidate => candidate.required?.includes(name))) required.add(name);
      }
      delete result[key];
    }
    result.properties = properties;
    if (required.size) result.required = [...required];

  }
  return result;
}

module.exports = { objectToolParameters };
