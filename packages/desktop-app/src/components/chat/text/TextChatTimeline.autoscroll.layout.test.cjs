const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const esbuild = require('esbuild');
const postcss = require('postcss');
const tailwind = require('tailwindcss');
const { chromium } = require('playwright');

// Keep the real timeline, message cards, grouping, scroll handlers and observers.
// Only replace unrelated app services and unopened tool/dialog/media surfaces.
const select = 'const select = state => selector => typeof selector === "function" ? selector(state) : state;';
const empty = 'export default () => null;';
const mocks = new Map([
  ['analytics', 'export default { trackEvent() {}, track() {} };'],
  ['api/runtime-api', 'export const getRuntimeAPI = () => ({});'],
  ['config/remote-runtime', 'export const getRemoteRuntime = () => ({});'],
  ['hooks/useAuth', 'export const useAuth = () => ({user: null});'],
  ['i18n', 'export const useTypedTranslation = () => ({t: key => key});'],
  ['stores/agentStore', select + 'export const useAgentStore = select({agents: []});'],
  ['stores/sessionConversationStore', select + 'export const useSessionConversationStore = select({conversations: {}});'],
  ['stores/sessionStreamingStore', select + 'export const useSessionStreamingStore = select({activeSessions: {}, endedSessions: {}, isActive: () => false});'],
  ['stores/voiceSessionStore', select + 'export const useVoiceSessionStore = select({sessions: {}, getSessionState: () => ({})});'],
  ['stores/toolPresentationStore', select + 'export const useToolPresentationStore = select({buildExecutionFromPendingApproval: () => null, matchesPendingApproval: () => false}); useToolPresentationStore.getState = () => ({}); export const resolveToolPresentationModel = () => ({});'],
  ['dialog/chatSettingsStore', select + 'export const useChatSettingsStore = select({sessions: {}});'],
  ['MarkdownRenderer', 'import React from "react"; export default ({content}) => React.createElement("div", null, content); export const getSessionMediaIdentity = value => value; export const getSessionMediaIdentitiesFromMarkdown = () => new Set();'],
  ['shared/SecureMedia', 'import React from "react"; export const SESSION_ASSET_SCHEME = "aglit-ai"; export const resolveSessionAssetSrc = paths => paths[0] || null; export const buildSessionAssetUrl = value => value; export const SecureImage = props => React.createElement("img", {alt: props.alt}); export const SecureVideo = () => null; export const SecureAudio = () => null;'],
  ['shared/ExpandableSecureMedia', 'export const ExpandableSecureImage = () => null; export const ExpandableSecureVideo = () => null;'],
  ['Dialog', 'export const Dialog = () => null;'],
  ['AssistantReasoningDialog', empty],
  ['ToolDetailDialog', 'export const ToolDetailDialog = () => null;'],
  ['FormattedToolRequestAndResponse', 'export const FormattedToolRequestAndResponse = () => null; export const hasFormattedView = () => false;'],
  ['PastedContentInput', 'export const stripPastedTags = value => value;'],
  ['shared/ToolExecutionPill', 'export const ToolExecutionPill = () => null; export const isToolExecutionHiddenFromPill = () => false;'],
  ['shared/ToolIcon', 'export const ToolIcon = () => null;'],
  ['tools/response/system/TaskAssignmentPreview', 'export const TaskAssignmentPreview = () => null; export const isTaskAssignment = () => false; export const selectTaskAssignments = () => [];'],
  ['text/MessageOriginLink', 'export const MessageOriginLink = () => null;'],
  ['text/TimelineToolTransition', 'export const TimelineToolTransition = () => null;'],
  ['tool-previews/TimelinePreviewViewport', 'export const TimelinePreviewViewport = () => null;'],
  ['utils/toolPreview', 'export const resolveToolPreviewMetadata = tool => tool.metadata || {};'],
  ['utils/externalLinks', 'export const openExternalUrl = () => {};'],
  ['generated/tool-client', 'export const p1_chatTools = {};'],
]);

test('user → thought → speak scrolls the real speak card into the viewport', { timeout: 60000 }, async () => {
  const component = path.join(__dirname, 'TextChatTimeline.tsx');
  const entry = [
    'import React from "react";',
    'import { createRoot } from "react-dom/client";',
    'import { flushSync } from "react-dom";',
    'import { TextChatTimeline } from ' + JSON.stringify(component) + ';',
    'const root = createRoot(document.getElementById("root"));',
    'let sessionId = ""; let messages = []; let sent = 0;',
    'const render = () => flushSync(() => root.render(React.createElement(TextChatTimeline, {',
    '  sessionId, agentId: "fixture-agent", isChatActiveOverride: true, userMessageSentCounter: sent,',
    '  formatTimestamp: () => "10:00 PM", sessionProp: {id: sessionId, agentId: "fixture-agent", agentName: "Agle",',
    '  startTime: new Date(1000), lastActivity: new Date(100000), messages: [...messages], toolExecutions: [], sessionContext: {}}',
    '})));',
    'window.startChat = id => { sessionId = id; sent = 0; messages = Array.from({length: 20}, (_, index) => ({',
    '  id: "history-" + index, role: index % 2 ? "assistant" : "user", content: "Previous message " + index, timestamp: new Date(1000 + index)',
    '})); render(); };',
    'window.appendCard = (kind, content) => {',
    '  messages.push({id: kind + "-" + messages.length, role: kind === "user" ? "user" : "assistant", content,',
    '    timestamp: new Date(2000 + messages.length), messageType: kind === "thought" ? "thought" : "message",',
    '    metadata: kind === "speech" ? {source: "speak", fromSpeakTool: true} : {}});',
    '  if (kind === "user") sent++; render();',
    '};',
    'window.refreshChat = render;',
  ].join('\n');
  const bundle = await esbuild.build({
    stdin: { contents: entry, resolveDir: __dirname },
    bundle: true, write: false, platform: 'browser', jsx: 'automatic',
    nodePaths: [path.dirname(require.resolve('react/package.json')) + '/..'],
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    plugins: [{
      name: 'unrelated-app-services',
      setup(build) {
        build.onResolve({ filter: /.*/ }, args => {
          const resolved = path.resolve(args.resolveDir, args.path).replace(/\.(tsx?|jsx?)$/, '');
          const key = [...mocks.keys()].find(key => args.path === key || resolved.endsWith('/' + key));
          return key ? { path: key, namespace: 'timeline-fixture' } : undefined;
        });
        build.onLoad({ filter: /.*/, namespace: 'timeline-fixture' }, args => ({contents: mocks.get(args.path), loader: 'js', resolveDir: __dirname}));
      },
    }],
  });
  const cssFiles = ['TextChatTimeline.tsx', 'TextMessageItem.tsx', 'ChatCard.tsx', 'TimelineRows.tsx', '../shared/ChatParticipantAvatar.tsx'];
  const css = await postcss([tailwind({content: cssFiles.map(file => ({raw: fs.readFileSync(path.join(__dirname, file), 'utf8')}))})])
    .process('@tailwind base; @tailwind utilities;', {from: undefined});
  const browser = await chromium.launch({headless: true, channel: 'chrome'});
  let page;
  const errors = [];
  try {
    page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => { errors.push(error.message); console.error(error.stack); });
    await page.route('**/*', route => route.abort());
    for (const width of [390, 900]) {
      await page.setViewportSize({width, height: 720});
      await page.setContent('<style>' + css.css + 'body{font:16px/1.5 system-ui}#root{height:600px;display:flex;flex-direction:column;min-height:0}</style><div id="root"></div>');
      await page.addScriptTag({content: bundle.outputFiles[0].text});
      await page.evaluate(width => window.startChat('follow-' + width), width);
      await page.waitForFunction(() => {
        const viewport = document.querySelector('.session-timeline-virtuoso');
        return viewport && viewport.scrollHeight > viewport.clientHeight && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 2;
      });
      // Exact arrival order, including an explicit user send.
      await page.evaluate(() => window.appendCard('user', 'Please check my request'));
      await page.waitForFunction(() => document.querySelector('[data-chat-card-kind="user"]:last-child') || document.body.textContent.includes('Please check my request'));
      await page.evaluate(() => window.appendCard('thought', 'I am checking the request now. '.repeat(12)));
      await page.waitForFunction(() => [...document.querySelectorAll('[data-chat-card-kind="thought"]')].some(card => card.textContent.includes('I am checking')));
      const beforeSpeak = await page.$eval('.session-timeline-virtuoso', node => node.scrollTop);
      await page.evaluate(() => {
        window.appendCard('speech', 'I checked your request. This is the spoken answer.');
        // Same-key reconciliation before the pending follow frame.
        window.refreshChat();
      });
      await page.waitForFunction(() => {
        const viewport = document.querySelector('.session-timeline-virtuoso');
        const card = document.querySelector('[data-chat-card-kind="speech"]');
        if (!viewport || !card) return false;
        const bounds = viewport.getBoundingClientRect();
        const speak = card.getBoundingClientRect();
        return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 2 &&
          speak.top >= bounds.top - 1 && speak.bottom <= bounds.bottom + 1;
      });
      const state = await page.evaluate(() => {
        const viewport = document.querySelector('.session-timeline-virtuoso');
        return {
          kinds: [...document.querySelectorAll('[data-chat-card-kind]')].slice(-3).map(card => card.dataset.chatCardKind),
          text: document.querySelector('[data-chat-card-kind="speech"]').textContent,
          scrollTop: viewport.scrollTop,
          bottomGap: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight,
        };
      });
      assert.deepEqual(state.kinds, ['user', 'thought', 'speech']);
      assert.match(state.text, /This is the spoken answer/);
      assert.ok(state.bottomGap <= 2, JSON.stringify(state));
      assert.ok(beforeSpeak > 0, 'The test must exercise an overflowing timeline');
      console.log(JSON.stringify({width, scenario: 'user-thought-speak', ...state}));
      if (process.env.AGLIT_LAYOUT_PROOF_DIR) {
        fs.mkdirSync(process.env.AGLIT_LAYOUT_PROOF_DIR, {recursive: true});
        await page.screenshot({path: path.join(process.env.AGLIT_LAYOUT_PROOF_DIR, 'user-thought-speak-' + width + '.png')});
      }

      // New output must preserve deliberate history reading.
      await page.evaluate(width => window.startChat('reading-' + width), width);
      await page.waitForFunction(() => {
        const viewport = document.querySelector('.session-timeline-virtuoso');
        return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 2;
      });
      await page.evaluate(() => window.appendCard('user', 'Please check my request'));
      await page.evaluate(() => window.appendCard('thought', 'I am checking the request now.'));
      await page.waitForTimeout(400);
      await page.$eval('.session-timeline-virtuoso', node => {
        node.scrollTop -= 300;
        node.dispatchEvent(new Event('scroll'));
      });
      const readingTop = await page.$eval('.session-timeline-virtuoso', node => node.scrollTop);
      await page.evaluate(() => window.appendCard('speech', 'Spoken output while reading history'));
      await page.waitForTimeout(450);
      const reading = await page.$eval('.session-timeline-virtuoso', node => ({
        top: node.scrollTop, bottomGap: node.scrollHeight - node.scrollTop - node.clientHeight,
      }));
      assert.ok(Math.abs(reading.top - readingTop) <= 2, JSON.stringify({readingTop, reading}));
      assert.ok(reading.bottomGap > 80, JSON.stringify(reading));
      console.log(JSON.stringify({width, scenario: 'preserve-history', ...reading}));
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error('Browser errors:', errors);
    if (page) {
      console.error(await page.evaluate(() => ({
        text: document.body.textContent.slice(0, 2000),
        viewport: (() => {
          const node = document.querySelector('.session-timeline-virtuoso');
          return node && {top: node.scrollTop, height: node.scrollHeight, client: node.clientHeight};
        })(),
      })));
    }
    throw error;
  } finally {
    await browser.close();
  }
});
