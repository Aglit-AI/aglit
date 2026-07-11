const assert = require('node:assert/strict');
const test = require('node:test');
const { Linter } = require('eslint');
const { restrictedImportRules } = require('./restricted-imports');

const lint = source =>
  new Linter().verify(source, {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
    },
    rules: restrictedImportRules,
  });

test('rejects private compiled package imports and requires', () => {
  const messages = lint(`
    import { callLocalSdkIpc } from '@aglit-ai/sdk/dist/ipc-client';
    import { AuthType } from '@google/gemini-cli-core/dist/src/core/contentGenerator.js';
    const sdk = require('../../packages/sdk/dist/index.js');
  `);

  assert.equal(messages.length, 3);
  assert.deepEqual(
    messages.map(message => message.ruleId),
    ['no-restricted-imports', 'no-restricted-imports', 'no-restricted-modules']
  );
});

test('allows public package entrypoints and official ESM js subpaths', () => {
  const messages = lint(`
    import { callLocalSdkIpc } from '@aglit-ai/sdk';
    import { AuthType } from '@google/gemini-cli-core';
    import { Client } from '@modelcontextprotocol/sdk/client/index.js';
    const sdk = require('@aglit-ai/sdk');
  `);

  assert.deepEqual(messages, []);
});
