const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const { JSDOM } = require('jsdom');
const ts = require('typescript');

function productionModule(file, imports) {
  const context = {
    exports: {},
    window: global.window,
    document: global.document,
    navigator: global.window?.navigator,
    console: { log() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    require: name => {
      if (name in imports) return imports[name];
      throw new Error(`Unexpected import: ${name}`);
    },
  };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText,
    context
  );
  return context.exports;
}

test('pending Speak remains cancelable without claiming microphone capture; confirmed capture becomes active', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test' });
  const previous = { window: global.window, document: global.document };
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  let finish;
  let cancels = 0;
  const recorder = {
    recordingState: 'idle',
    audioLevel: 0,
    error: null,
    startRecording: () =>
      new Promise(resolve => {
        finish = resolve;
      }),
    cancelRecording: () => cancels++,
    disconnectWebSocket() {},
  };
  const common = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': {
      Loader2: () => React.createElement('svg', { 'data-spinner': true }),
      Send: () => null,
    },
  };
  const button = productionModule(path.join(__dirname, '../voice/VoiceWaveButton.tsx'), common);
  const composer = productionModule(path.join(__dirname, 'NewChatComposer.tsx'), {
    ...common,
    'react-dom': require('react-dom'),
    '@/hooks/useAudioRecorder': { useAudioRecorder: () => recorder },
    '@/hooks/useToast': { useToast: () => ({ error() {} }) },
    '@/stores/attachmentStore': {
      normalizePendingAttachments: () => [],
      useAttachmentStore: select =>
        select({
          attachments: {},
          clearPendingAttachment() {},
          addPendingAttachments() {},
          removePendingAttachment() {},
        }),
    },
    '../PastedContentInput': { PastedContentInput: () => null },
    '../shared/ChatAttachmentControls': { ChatAttachmentControls: () => null },
    '../shared/chatInputAttachmentUtils': {
      buildAttachmentFromFile() {},
      dataTransferHasFiles: () => false,
      formatFileSize: () => '',
      getFilesFromFileList: () => [],
      resolveAttachmentPreview: () => null,
    },
    '../voice/VoiceWaveButton': button,
    './NewChatAttachmentChip': { NewChatAttachmentChip: () => null },
    './newChatComposerState': { shouldShowNewChatSpeakAction: () => true },
  });
  const root = createRoot(document.getElementById('root'));
  const props = {
    agentId: 'test-agent',
    agentDisplayName: 'Test',
    attachmentSessionId: 'draft',
    draft: '',
    onDraftChange() {},
    onSubmit() {},
    onStartVoice() {},
    launchingText: false,
    launchingVoice: false,
    initializingSession: false,
    canSend: false,
  };
  try {
    await act(async () => root.render(React.createElement(composer.NewChatComposer, props)));
    let control = document.querySelector('button');
    await act(async () => control.click());
    control = document.querySelector('button');
    assert.equal(control.getAttribute('aria-label'), 'Cancel voice startup');
    assert.equal(control.disabled, false);
    assert.equal(control.textContent, '');
    assert.ok(control.querySelector('[data-spinner]'));
    assert.ok(!control.className.includes('from-red-500'));
    recorder.recordingState = 'recording';
    await act(async () => finish());
    control = document.querySelector('button');
    assert.equal(control.getAttribute('aria-label'), 'Cancel listening');
    assert.ok(control.className.includes('from-red-500'));
    await act(async () => control.click());
    assert.ok(cancels > 0);
    assert.equal(document.querySelector('button').getAttribute('aria-label'), 'Speak');
    recorder.recordingState = 'connecting';
    await act(async () => document.querySelector('button').click());
    assert.equal(
      document.querySelector('button').getAttribute('aria-label'),
      'Cancel voice startup'
    );
    const beforeCancel = cancels;
    await act(async () => document.querySelector('button').click());
    assert.ok(cancels > beforeCancel);
    recorder.recordingState = 'recording';
    await act(async () => finish());
    assert.equal(document.querySelector('button').getAttribute('aria-label'), 'Speak');
    assert.ok(!document.querySelector('button').className.includes('from-red-500'));
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(global, previous);
  }
});
