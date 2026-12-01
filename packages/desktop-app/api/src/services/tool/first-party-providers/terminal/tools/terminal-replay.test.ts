const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TerminalService } = require('../../../../core/terminal/terminal-automation-service.ts');
const { TerminalStreamParser } = require('../terminal-events.ts');
const { ViewTerminalTool } = require('./view-terminal.ts');
const { getSnapshotContent } = require('./snapshot-terminal.ts');

test('PTY events stay in arrival order while persistence is pending', async () => {
  const service = Object.create(TerminalService.prototype);
  const session = {
    eventHistory: [],
    commandHistory: [{ id: 'command' }],
    activeCommandEntryId: 'command',
    streamParser: new TerminalStreamParser(),
  };
  const persisted = [];
  let releaseWrite;
  const pendingWrite = new Promise(resolve => { releaseWrite = resolve; });
  service.getSessionStorageBase = () => [];
  service.storageManager = {
    put: async (_key, _name, events) => {
      persisted.push(events.map(event => event.text));
    },
  };
  service.saveTerminalBufferEntry = () => pendingWrite;

  const first = service.processPtyDataForCommandState(session, 'one\ntwo\n', 'one\ntwo\n');
  const second = service.processPtyDataForCommandState(session, 'three\n', 'three\n');
  releaseWrite();
  await Promise.all([first, second]);

  assert.deepEqual(session.eventHistory.map(event => event.text), ['one', 'two', 'three']);
  assert.deepEqual(persisted.at(-1), ['one', 'two', 'three']);
  assert.equal(session.commandHistory[0].output, 'one\ntwo\nthree');
});

test('a restored zsh transcript drops redraws before the new command starts', async () => {
  const service = Object.create(TerminalService.prototype);
  const session = {
    shell: '/bin/zsh',
    eventHistory: [{ type: 'command_output', text: 'retained history' }],
    commandHistory: [{ id: 'fresh' }],
    streamParser: new TerminalStreamParser(),
    privacyMode: 'private',
  };
  const processChunk = chunk => service.processPtyDataForCommandState(session, chunk, chunk);
  await processChunk('\x1b]133;A\x07');
  session.activeCommandEntryId = 'fresh';
  session.streamParser.setLastCommand('echo fresh');
  await processChunk('\x1b=echo stale\x1b[5Dfresh\r\n\x1b]133;');
  await processChunk('C\x07fresh\r\n\x1b]133;D;0\x07');

  assert.deepEqual(session.eventHistory.filter(event => event.text).map(event => event.text), [
    'retained history',
    'fresh',
  ]);
  assert.equal(session.commandHistory[0].output, 'fresh');
  assert.equal(session.commandHistory[0].exitCode, 0);
});

test('a replacement PTY resets raw terminal modes once without changing transcript text', () => {
  const service = Object.create(TerminalService.prototype);
  const session = {
    windowId: 'terminal',
    alternateScreenActive: true,
    rawPtyBacklog: 'previous screen',
  };
  const raw = [];
  const transcript = [];
  let onData;
  service.notifyRawStreamSubscribers = (_windowId, data) => raw.push(data);
  service.appendToBacklog = () => 1;
  service.broadcastToSubscribers = () => {};
  service.processPtyDataForCommandState = (_session, text) => transcript.push(text);
  service.attachPtyToSession(session, {
    onData: callback => { onData = callback; },
    onExit: () => {},
  });
  onData('new prompt');
  onData('new output');

  assert.equal(session.alternateScreenActive, false);
  assert.deepEqual(raw, ['\x1b[?1049l\x1b[?47l\x1b[!p\x1b>new prompt', 'new output']);
  assert.deepEqual(transcript, ['new prompt', 'new output']);
});

test('first view of restored history prefers ordered events to raw shell redraws', async () => {
  const tool = new ViewTerminalTool();
  tool.finalizeTerminalResult = result => result;
  const session = {
    headless: true,
    windowId: 'terminal',
    eventHistory: [
      { type: 'command_input', text: 'printf result' },
      { type: 'command_output', text: '\x1b=result\x1b>' },
    ],
    commandHistory: [],
  };
  const service = {
    getTerminalBacklog: () => Array.from({ length: 25 }, (_, index) => `stale echo ${index}\r\n`).join(''),
  };
  const result = await tool.captureTerminalOutput(service, session, 'session', 'terminal', 'Read terminal');

  assert.equal(result._meta.bufferSource, 'events');
  assert.equal(result._meta.result.output, '$ printf result\nresult');
});

test('snapshots use the clean transcript unless the alternate screen is active', () => {
  const service = { getTerminalBacklog: () => 'raw redraw' };
  const eventHistory = [
    { type: 'command_input', text: 'echo fresh' },
    { type: 'command_output', text: '\x1b=fresh\x1b>' },
  ];
  assert.equal(getSnapshotContent(service, 'terminal', { eventHistory }), '$ echo fresh\nfresh');
  assert.equal(getSnapshotContent(service, 'terminal', { eventHistory, alternateScreenActive: true }), 'raw redraw');
});

test('a keypad toggle split across PTY chunks is not visible in events', () => {
  const parser = new TerminalStreamParser();
  assert.deepEqual(parser.processChunk('\x1b'), []);
  assert.deepEqual(parser.processChunk('=result\x1b>\n').map(event => event.text), ['result']);
});
import 'reflect-metadata';
