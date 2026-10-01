/** Resolve collected named definitions and their JSON-pointer subpaths without weakening failures. */
function resolveToolSchemaReference(reference, definitions, prefixedName) {
  const fragment = reference.split('#').at(-1);
  const parts = fragment
    .split('/')
    .filter(Boolean)
    .map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  const definitionIndex = parts.indexOf('$defs');
  const name = definitionIndex >= 0 ? parts[definitionIndex + 1] : parts.at(-1);
  const tail = definitionIndex >= 0 ? parts.slice(definitionIndex + 2) : [];
  const actualName = prefixedName && Object.hasOwn(definitions, prefixedName) ? prefixedName : name;
  let schema =
    actualName && Object.hasOwn(definitions, actualName) ? definitions[actualName] : undefined;
  for (const part of tail) {
    schema =
      schema && typeof schema === 'object' && Object.hasOwn(schema, part)
        ? schema[part]
        : undefined;
  }
  if (!schema || typeof schema !== 'object')
    throw new Error(`Unresolved tool schema reference: ${reference}`);
  return {
    name: actualName,
    schema,
    nested: tail.length > 0,
    key: [actualName, ...tail].join('/'),
  };
}
module.exports = { resolveToolSchemaReference };
