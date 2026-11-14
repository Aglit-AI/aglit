'use strict';

// Approved product contract: docs/development/screen-control-identity.md.
// These values identify the native permission owner, never a CLI/runtime version.
const identities = Object.freeze({
  production: Object.freeze({
    environment: 'production',
    appId: 'ai.aglit.screen-control',
    productName: 'Aglit Screen Control',
  }),
  staging: Object.freeze({
    environment: 'staging',
    appId: 'ai.aglit.screen-control.staging',
    productName: 'Aglit Screen Control (Staging)',
  }),
  dev: Object.freeze({
    environment: 'dev',
    appId: 'ai.aglit.screen-control.dev',
    productName: 'Aglit Screen Control (Dev)',
  }),
});

function descriptor(environment) {
  if (!Object.hasOwn(identities, environment)) {
    throw new Error('Explicit production, staging or dev Screen Control environment required');
  }
  return identities[environment];
}

module.exports = { descriptor };
