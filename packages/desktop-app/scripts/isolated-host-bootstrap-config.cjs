'use strict';
const schema = require('./isolated-host-bootstrap.schema.json');

// Pure closed public settings parser, shared by the controller and package bootstrap.
function parseBootstrapConfiguration(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== 'googleLoginClientId,publicApiOrigin' ||
    typeof value.googleLoginClientId !== 'string' ||
    !new RegExp(schema.properties.googleLoginClientId.pattern).test(value.googleLoginClientId) ||
    !schema.properties.publicApiOrigin.enum.includes(value.publicApiOrigin)
  )
    throw new Error('Invalid nonproduction host bootstrap configuration');
  return { googleLoginClientId: value.googleLoginClientId, publicApiOrigin: value.publicApiOrigin };
}
module.exports = { parseBootstrapConfiguration };
