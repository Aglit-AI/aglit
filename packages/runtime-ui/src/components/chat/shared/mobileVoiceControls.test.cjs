const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

// Exercise the real composer render and click handlers with isolated stores/audio.
function fixture({ draft = '', running = false, voice = false, attachments = [] } = {}) {
  const actions = [];
  const noop = () => {};
  const react = {
    lazy: () => 'Lazy', Suspense: 'Suspense', memo: value => value, useCallback: value => value, useMemo: read => read(),
    useRef: current => ({ current }), useState: initial => [initial, noop],
    useEffect: noop, useLayoutEffect: noop,
  };
  const jsx = (type, props) => ({ type, props });
  const voiceState = { isVoiceMode: voice, recordingState: voice ? 'recording' : 'idle', micAudioLevel: 0 };
  const voiceStore = { sessions: {}, requestVoiceStart: id => actions.push(['start', id]),
    requestVoiceStop: id => actions.push(['stop', id]), clearSuggestion: noop };
  const attachmentStore = { attachments: { chat: attachments }, clearPendingAttachment: noop,
    addPendingAttachments: noop, removePendingAttachment: noop };
  const imports = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-dom': { flushSync: fn => fn() },
    '@/i18n': { useTypedTranslation: () => ({ t: key => key }) },
    '../../../analytics': { __esModule: true, default: { trackEvent: noop } },
    '../../../hooks/useToast': { useToast: () => ({ error: noop }) },
    '@/hooks/useToast': { useToast: () => ({ error: noop }) },
    '../../../stores/voiceSessionStore': { useVoiceSession: () => voiceState, useVoiceSessionStore: select => select(voiceStore) },
    '../../../stores/sessionStreamingStore': { useSessionStreamingStore: select => select({ activeSessions: {}, getActivityState: () => ({ isRunActive: running }) }) },
    '../../../stores/attachmentStore': { normalizePendingAttachments: value => value || [], useAttachmentStorageKey: () => 'chat', useAttachmentStore: select => select(attachmentStore) },
    '../../../utils/debugFlags': {},
    './chatInputPlaceholder': { resolveChatInputPlaceholder: () => 'Message' },
    './useMobileChatViewport': { useMobileChatViewport: noop },
    '../shared/useMobileChatViewport': { useMobileChatViewport: noop },
    './useMobileVoiceComposerFocus': { useMobileVoiceComposerFocus: noop },
    '../../../config/app-execution-context': { isElectronDesktopContext: () => false },
    '@/hooks/useRealtimeVoiceTranscription': { useRealtimeVoiceTranscription: () => { throw Error('New chat must let the real voice session own microphone capture'); } },
  };
  imports['@/stores/attachmentStore'] = imports['../../../stores/attachmentStore'];
  function load(file) {
    const module = { exports: {} };
    const code = transformSync(fs.readFileSync(file, 'utf8'), { loader: file.endsWith('tsx') ? 'tsx' : 'ts', format: 'cjs', jsx: 'automatic' }).code;
    vm.runInNewContext(code, { module, exports: module.exports, console, process: { env: { NODE_ENV: 'test' } }, window: {},
      require(name) {
        if (name in imports) return imports[name];
        if (name === './chatInputPrimaryAction' || name === './newChatComposerState' || name.endsWith('/chatInputAttachmentUtils')) return load(path.resolve(path.dirname(file), name + '.ts'));
        // Children and attachment helpers do not own voice action selection.
        return new Proxy({}, { get: (_, key) => key });
      },
    }, { filename: file });
    return module.exports;
  }
  const props = { voiceAvailable: true, sessionId: 'chat', showUnsafeWarning: false, followUpMessage: draft,
    onMessageChange: noop, onSendClick: text => actions.push(['send', text]), followUpDisabled: false,
    ...(running ? { onAbort: () => actions.push(['abort']) } : {}) };
  const panel = load(path.join(__dirname, 'ChatInputPanel.tsx')).ChatInputPanel(props);
  const newChat = (overrides = {}) => load(path.join(__dirname, '../new-chat/NewChatComposer.tsx')).NewChatComposer({
    voiceAvailable: true, employeeId: 'agent', agentDisplayName: 'Lucas', attachmentSessionId: 'chat', attachmentStorageKey: 'chat', draft,
    onDraftChange: noop, onSubmit: text => actions.push(['submit', text]), onStartVoice: transcript => actions.push(['launchVoice', transcript]),
    launchingText: false, launchingVoice: false, initializingSession: false, canSend: Boolean(draft), ...overrides,
  });
  return { actions, panel, newChat };
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}
function waveform(tree) {
  const buttons = nodes(tree).filter(node => node.type === 'VoiceWaveButton');
  assert.equal(buttons.length, 1, 'one discoverable waveform action');
  return buttons[0];
}

test('existing mobile chat retains voice beside a draft and does not send it on voice click', () => {
  const h = fixture({ draft: 'Keep this draft' });
  waveform(h.panel).props.onClick();
  assert.deepEqual(h.actions, [['start', 'chat']]);
  nodes(h.panel).find(node => node.type === 'button' && node.props['aria-label'] === 'chat.sendFollowUp').props.onClick();
  assert.deepEqual(h.actions, [['start', 'chat'], ['send', 'Keep this draft']]);
});
test('voice and task Stop remain independent during a running mobile chat', () => {
  const h = fixture({ running: true });
  waveform(h.panel).props.onClick();
  nodes(h.panel).find(node => node.type === 'button' && node.props['aria-label'] === 'chat.terminateRequest').props.onClick();
  assert.deepEqual(h.actions, [['start', 'chat'], ['abort']]);
});
test('an active voice session can be ended while a text draft exists', () => {
  const h = fixture({ voice: true, draft: 'Unsent' });
  waveform(h.panel).props.onClick();
  assert.deepEqual(h.actions, [['stop', 'chat']]);
});
test('idle empty chat has one waveform and no redundant empty send', () => {
  const h = fixture();
  waveform(h.panel);
  assert.equal(nodes(h.panel).some(node => node.props?.['aria-label'] === 'chat.sendFollowUp'), false);
});
test('new chat replaces Voice with Send while drafting', () => {
  const h = fixture({ draft: 'Unsent request' });
  const tree = h.newChat();
  assert.equal(nodes(tree).some(node => node.type === 'VoiceWaveButton'), false);
  assert.equal(nodes(tree).some(node => node.props?.['aria-label'] === 'Send message'), true);
  assert.deepEqual(h.actions, []);
});
test('new chat uses Send for attachments without text', () => {
  const h = fixture({ attachments: [{ id: 'test-file', name: 'sample.txt', mimeType: 'text/plain', size: 1 }] });
  const tree = h.newChat();
  assert.equal(nodes(tree).some(node => node.type === 'VoiceWaveButton'), false);
  assert.equal(nodes(tree).some(node => node.props?.['aria-label'] === 'Send message'), true);
});

test('new empty chat launches voice without a separate transcription recorder', () => {
  const h = fixture();
  waveform(h.newChat()).props.onClick();
  assert.deepEqual(h.actions, [['launchVoice', '']]);
});
test('new chat does not launch another voice session while one is opening', () => {
  const h = fixture();
  const button = waveform(h.newChat({ launchingVoice: true }));
  assert.equal(button.props.disabled, true);
  button.props.onClick();
  assert.deepEqual(h.actions, []);
});
