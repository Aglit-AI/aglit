const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const Ajv = require('ajv');
const { navigateToUrl, snapshot, selectFile } = require('./google-play-console-review');

const ajv = new Ajv({ validateFormats: false });
const validators = Object.fromEntries(['navigate', 'execute_javascript', 'select_file'].map(action => {
  const schema = YAML.parse(fs.readFileSync(path.resolve(__dirname, '../../types/schema/tool-schemas/browser', `${action}.yaml`), 'utf8'));
  return [action, ajv.compile(Object.values(schema.$defs)[0])];
}));
function mockSdk(calls) {
  let sessionId;
  return {
    async executeTool({ request }) {
      assert.notEqual(request._meta.sessionId, 'hidden');
      sessionId ||= request._meta.sessionId;
      assert.equal(request._meta.sessionId, sessionId);
      const args = request.params.arguments;
      const input = Object.fromEntries(Object.entries(args).filter(([key]) => !key.startsWith('x_aglit_ai_')));
      assert.equal(validators[args.action](input), true, JSON.stringify(validators[args.action].errors));
      calls.push(input);
      return { data: { result: { content: [{ type: 'text', text: '{"success":true}' }], _meta: { tabId: '123', windowId: '456', ...(args.action === 'execute_javascript' ? { returnValue: { stdout: '{\"text\":\"Publishing overview\"}', result: { text: 'Publishing overview', controls: [] }, success: true } } : {}) } } } };
    },
  };
}
test('Play navigation uses the current contract and reuses its owned background tab', async () => {
  const calls = []; const sdk = mockSdk(calls); const config = { timeoutMs: 1000 };
  await navigateToUrl(sdk, config, 'https://play.google.com/console', 'Open release review');
  await navigateToUrl(sdk, config, 'https://play.google.com/console/publishing', 'Read review status');
  assert.equal(calls[0].runtime, 'chrome'); assert.equal(calls[0].openInBackground, true);
  assert.equal(calls[0].tabId, undefined); assert.equal(calls[1].tabId, '123');
});
test('Play snapshots send only execute_javascript action fields to the owned tab', async () => {
  const calls = []; const result = await snapshot(mockSdk(calls), { tabId: '123', windowId: '456', timeoutMs: 1000 });
  assert.equal(calls[0].tabId, '123'); assert.equal(calls[0].windowId, undefined);
  assert.equal(result.text, 'Publishing overview');
});
test('Play file selection uses the current file-picker contract', async () => {
  const calls = []; await selectFile(mockSdk(calls), { tabId: '123', windowId: '456', timeoutMs: 1000 }, '/release/app-release.aab');
  assert.equal(calls[0].filePath, '/release/app-release.aab'); assert.equal(calls[0].windowId, '456');
});
