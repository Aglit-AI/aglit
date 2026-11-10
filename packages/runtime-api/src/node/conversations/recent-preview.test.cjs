const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Exercise the actual selectors without booting the device/provider service graph.
function declarations(file, names) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
    file.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  return names.map(name => {
    for (const node of source.statements) {
      if (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(source) === name))
        return node.getText(source).replace(/^export /, '');
      if (ts.isClassDeclaration(node)) {
        const method = node.members.find(m => m.name?.getText(source) === name);
        if (method) return method.getText(source);
      }
    }
    throw Error('Missing selector ' + name);
  }).join('\n');
}
function evaluate(source, context, result) {
  return vm.runInNewContext(ts.transpileModule(source + '\n' + result, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText, context);
}
const backend = path.join(__dirname, 'chat-history-service.ts');
const helpers = declarations(backend, ['asRecord', 'pickNonEmptyString',
  'getLatestVisualFramePathFromLiveStream', 'extractToolProofFramePath']);
const methods = declarations(backend, ['resolveRecentPreviewFramePath', 'resolveRecentPreviewFramePathFromToolUse']);
const Selector = evaluate(helpers + '\nclass Selector {\n' + methods + '\n}', {
  path, fsPromises: fs.promises
}, 'Selector');
function fixture() {
  const selector = new Selector();
  selector.resolveValidatedRecentPreviewFramePath = async value =>
    typeof value === 'string' && value.endsWith('.png') ? value : undefined;
  selector.getToolUsePreviewScanLimit = () => 40;
  return selector;
}

test('automatic previews use the most recently updated browser or desktop stream', async () => {
  const f = fixture();
  f.resolveRecentPreviewFramePathFromToolUse = async () => 'older-proof.png';
  const streams = {
    newest: { appId: 'browser', updatedAt: 300, frames: [{ type: 'visual', path: 'browser.png' }] },
    older: { appId: 'desktop', updatedAt: 100, frames: [{ type: 'visual', path: 'desktop.png' }] }
  };
  assert.equal(await f.resolveRecentPreviewFramePath(streams, '/session'), 'browser.png');
  streams.older.updatedAt = 400;
  assert.equal(await f.resolveRecentPreviewFramePath(streams, '/session'), 'desktop.png');
});
test('invalid or nonvisual latest frames fall back without suppressing usable images', async () => {
  const f = fixture();
  f.resolveRecentPreviewFramePathFromToolUse = async () => 'proof.png';
  assert.equal(await f.resolveRecentPreviewFramePath({
    terminal: { updatedAt: 200, frames: [{ type: 'terminal', path: 'terminal.ansi' }] }
  }, '/session'), 'proof.png');
  assert.equal(await f.resolveRecentPreviewFramePath({}, '/session', { allowToolUseFallback: false }), undefined);
});
test('native structured capture results work without respond_to_user', async () => {
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'recent-preview-'));
  try {
    fs.mkdirSync(path.join(directory, 'tool-use'));
    fs.writeFileSync(path.join(directory, 'tool-use', '001.json'), JSON.stringify({
      request: { toolName: 'p1_browser_use', arguments: { action: 'capture' } },
      response: { structuredContent: { latestFrame: { sessionAssetUri: 'native.png' } } }
    }));
    assert.equal(await fixture().resolveRecentPreviewFramePath({}, directory), 'native.png');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

const panel = path.resolve(__dirname, '../../../../runtime-ui/src/components/RecentConversationsPanel.tsx');
const clientSource = declarations(panel, ['TOOL_EXECUTION_PREVIEW_SCAN_LIMIT', 'PREVIEW_IMAGE_EXTENSION_REGEX',
  'PREVIEW_NON_IMAGE_HINTS', 'asRecord', 'pickNonEmptyString', 'isRenderablePreviewFramePath',
  'isVisibleToolExecutionRecord', 'extractPreviewFramePathFromMeta', 'parseToolExecutionPreviewMetadata',
  'resolvePreviewFramePathFromToolExecutions']);
const select = evaluate(clientSource, {
  URL, window: { location: { origin: 'https://dev.aglit.ai' } },
  resolveToolPreviewMetadata: execution => execution.result?.structuredContent ?? execution.result?._meta
}, 'resolvePreviewFramePathFromToolExecutions');
test('mounted recent chats use current native evidence after a native final response', () => {
  assert.equal(select([
    { id: 'old', result: { _meta: { framePath: 'old.png' } } },
    { id: 'new', toolName: 'p1_browser_use', result: {
      structuredContent: { latestFrame: { sessionAssetUri: '/session-assets/agent/chat/new.png' } }
    } }
  ]), '/session-assets/agent/chat/new.png');
  assert.equal(select([{ id: 'terminal', result: { _meta: { framePath: 'output.ansi' } } }]), undefined);
});
