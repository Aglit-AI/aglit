// Tool results reach the model without long values repeated in [TOOL RESULT].
// Run from packages/desktop-app: ../../node_modules/.bin/tsx --test <this file>
// CommonJS form because packages/desktop-app is "type": "commonjs".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeMcpBusinessOutput,
  omitRepeatedText,
  REPEATED_TEXT_PLACEHOLDER,
} = require('./mcp-tool-business-output.ts');

const longOutput = 'line of terminal output\n'.repeat(40);
const hint = { x_aglit_ai_hint: 'Todo reminder.' };

const toolResultBlock = (out: { content: Array<{ text?: string }> }) => {
  const block = out.content.find(item => item.text?.startsWith('[TOOL RESULT]\n'));
  return block ? JSON.parse(block.text!.slice('[TOOL RESULT]\n'.length)) : null;
};

test('replaces a long value the readable text already shows', () => {
  const out = normalizeMcpBusinessOutput({
    content: [{ type: 'text', text: `**Command Output**\n\`\`\`\n${longOutput}\n\`\`\`` }],
    _meta: { ...hint, result: { windowId: 'terminal-1', output: longOutput, commandExitCode: 0 } },
  });
  const structured = toolResultBlock(out);
  assert.equal(structured.output, REPEATED_TEXT_PLACEHOLDER);
  assert.equal(structured.windowId, 'terminal-1');
  assert.equal(structured.commandExitCode, 0);
  assert.ok(!out.content.map((item: { text?: string }) => item.text).join('').includes(longOutput + longOutput));
});

test('matches values that the readable text shows JSON-escaped', () => {
  const quoted = `say "hi"\n${longOutput}`;
  const text = JSON.stringify({ output: quoted }, null, 2);
  assert.equal(omitRepeatedText({ output: quoted }, text).output, REPEATED_TEXT_PLACEHOLDER);
});

test('replaces a large object the readable text already shows as JSON', () => {
  const inputSchema = { type: 'object', properties: { note: { type: 'string', description: longOutput.slice(0, 300) } } };
  const text = `Callable schema for p1_file action="view":\n\n${JSON.stringify({ toolName: 'p1_file', inputSchema })}`;
  const out = omitRepeatedText({ toolName: 'p1_file', inputSchema }, text) as Record<string, unknown>;
  assert.equal(out.inputSchema, REPEATED_TEXT_PLACEHOLDER);
  assert.equal(out.toolName, 'p1_file');
});

test('keeps long values that are not in the readable text', () => {
  const out = normalizeMcpBusinessOutput({
    content: [{ type: 'text', text: 'Saved the file.' }],
    _meta: { ...hint, result: { content: longOutput } },
  });
  assert.equal(toolResultBlock(out).content, longOutput);
});

test('keeps short repeated values such as ids and links', () => {
  const id = 'terminal-8650040f-04c0-477b-a510-c0b7688be486';
  assert.deepEqual(omitRepeatedText({ windowId: id, nested: [{ id }] }, `Terminal: ${id}`), {
    windowId: id,
    nested: [{ id }],
  });
});

test('does not resend output a view reports as unchanged', () => {
  const out = normalizeMcpBusinessOutput({
    content: [{ type: 'text', text: 'No new terminal output has been produced since the last view.' }],
    _meta: { ...hint, result: { windowId: 'terminal-1', output: longOutput, outputUnchanged: true } },
  });
  const structured = toolResultBlock(out);
  assert.equal(structured.output, '[unchanged since the last view]');
  assert.equal(structured.outputUnchanged, true);
});

test('delivers a barge-in user message once', () => {
  const message = 'Actually can you fix the claude repeat issue';
  const out = normalizeMcpBusinessOutput({
    content: [{ type: 'text', text: 'tool output' }],
    _meta: {
      x_aglit_user_msg: message,
      x_aglit_ai_hint: `[SYSTEM HINT] A user barge-in arrived.\n\n[INSTRUCTIONS] Acknowledge it.\n\n[USER MESSAGE] ${message}`,
    },
  });
  const all = out.content.map((item: { text?: string }) => item.text ?? '').join('\n');
  assert.equal(all.split(message).length - 1, 1, all);
  assert.match(all, /\[USER MESSAGE\] \(shown above\)/);
  assert.match(all, /\[INSTRUCTIONS\] Acknowledge it\./);
});

test('still appends runtime messages', () => {
  const out = normalizeMcpBusinessOutput({
    content: [{ type: 'text', text: longOutput }],
    _meta: { ...hint, result: { output: longOutput } },
  });
  assert.ok(out.content.some((item: { text?: string }) => item.text?.startsWith('[AGLIT RUNTIME MESSAGES]')));
});
