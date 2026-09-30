/** JSON Schema permits boolean schemas: true accepts any value; false accepts none. */
const booleanSchemaType = schema =>
  schema === true ? 'unknown' : schema === false ? 'never' : undefined;

module.exports = { booleanSchemaType };
