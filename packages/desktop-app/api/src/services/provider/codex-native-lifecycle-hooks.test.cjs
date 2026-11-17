const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const file = path.join(__dirname, 'codex-native-lifecycle-hooks.ts');
const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.CommonJS,
  esModuleInterop: true,
} }).outputText;
const hooks = {};
vm.runInNewContext(source, {
  exports: hooks,
  require: id => id === '@aglit-ai/types' ? {} : require(id),
  process,
});

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lifecycle-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { CODEX_HOME: home, AGLIT_CODEX_HOOK_GENERATION: randomUUID() };
  hooks.writeCodexLifecycleHook(env);
  const directory = hooks.codexLifecycleDirectory(env);
  const threadId = randomUUID();
  const turnId = randomUUID();
  const emitted = [];
  return {
    directory,
    script: path.join(home, hooks.CODEX_LIFECYCLE_HOOK_FILENAME),
    threadId,
    turnId,
    emitted,
    write(input) {
      const receipt = path.join(directory, randomUUID() + '.json');
      fs.writeFileSync(receipt, JSON.stringify(input), { mode: 0o600 });
      return receipt;
    },
    quarantinedFile(receipt) {
      return path.join(directory, 'unattributed', path.basename(receipt));
    },
    drain() {
      hooks.drainCodexLifecycleHooks(directory, threadId, turnId, (input, receiptPath) => {
        emitted.push([input, receiptPath]);
      });
    },
  };
}

function evidence(threadId, turnId, event = 'PreToolUse', toolName = 'exec_command') {
  return {
    hook_event_name: event,
    session_id: threadId,
    turn_id: turnId,
    tool_use_id: randomUUID(),
    tool_name: toolName,
    tool_input: { command: 'pwd' },
  };
}

test('foreign pre and post hooks are preserved without stopping or attributing the active turn', t => {
  const chat = fixture(t);
  const foreignThread = randomUUID();
  const foreignTurn = randomUUID();
  const foreignPre = evidence(foreignThread, foreignTurn);
  const foreignPost = { ...foreignPre, hook_event_name: 'PostToolUse', tool_response: {} };
  const foreignReceipts = [foreignPre, foreignPost].map(input => chat.write(input));
  const activePre = evidence(chat.threadId, chat.turnId, 'PreToolUse', 'mcp__codex_apps__test');
  const activePost = { ...activePre, hook_event_name: 'PostToolUse', tool_response: {} };
  const activeReceipts = [activePre, activePost].map(input => chat.write(input));

  chat.drain();

  for (const [index, input] of [foreignPre, foreignPost].entries()) {
    const receipt = foreignReceipts[index];
    assert.equal(fs.readFileSync(chat.quarantinedFile(receipt), 'utf8'), JSON.stringify(input));
    assert.equal(fs.existsSync(receipt + '.decision'), false);
  }
  assert.deepEqual(new Map(chat.emitted.map(([input, receipt]) => [receipt, JSON.stringify(input)])),
    new Map(activeReceipts.map((receipt, index) => [receipt, JSON.stringify([activePre, activePost][index])])));
  assert.equal(activeReceipts.some(receipt => fs.existsSync(receipt + '.decision')), false);
});

test('foreign connector pre hook receives a deny for its own exact invocation and exits', async t => {
  const chat = fixture(t);
  const input = evidence(randomUUID(), randomUUID(), 'PreToolUse', 'mcp__codex_apps__test');
  let output;
  const child = execFile(process.execPath, [chat.script], { timeout: 3000 }, (error, stdout) => {
    output = { error, stdout };
  });
  t.after(() => child.kill());
  child.stdin.end(JSON.stringify(input));
  let receipt;
  for (let tries = 0; tries < 100; tries++) {
    const name = fs.readdirSync(chat.directory).find(entry => entry.endsWith('.json'));
    if (name) {
      receipt = path.join(chat.directory, name);
      break;
    }
    if (output) break;
    await delay(10);
  }
  assert.ok(receipt, 'generated hook publishes a receipt');
  chat.drain();
  assert.deepEqual(chat.emitted, []);
  assert.equal(JSON.parse(fs.readFileSync(chat.quarantinedFile(receipt), 'utf8')).tool_use_id, input.tool_use_id);
  for (let tries = 0; !output && tries < 100; tries++) await delay(10);
  assert.ok(output, 'generated hook consumes its matching deny');
  assert.ifError(output.error);
  assert.equal(JSON.parse(output.stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(fs.existsSync(receipt + '.decision'), false);
});

test('a receipt in the active thread for a different turn is rejected', t => {
  const chat = fixture(t);
  const receipt = chat.write(evidence(chat.threadId, randomUUID()));
  assert.throws(() => chat.drain(), /does not belong to the active provider turn/);
  assert.deepEqual(chat.emitted, []);
  assert.equal(fs.existsSync(receipt), true);
  assert.equal(fs.existsSync(chat.quarantinedFile(receipt)), false);
});

test('malformed foreign connector evidence cannot emit or receive a decision', t => {
  const chat = fixture(t);
  const receipt = chat.write(evidence(randomUUID(), 'invalid-turn', 'PreToolUse', 'mcp__codex_apps__test'));
  assert.throws(() => chat.drain(), /Invalid foreign native lifecycle evidence/);
  assert.deepEqual(chat.emitted, []);
  assert.equal(fs.existsSync(receipt), true);
  assert.equal(fs.existsSync(chat.quarantinedFile(receipt)), false);
  assert.equal(fs.existsSync(receipt + '.decision'), false);
});
