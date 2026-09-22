import assert from 'node:assert/strict';
import test from 'node:test';

import { rewriteInferenceBodyForFallback } from '../src/glm-fallback.ts';
import {
  rewriteResponsesPayloadForCodexMcp,
  rewriteResponsesSseText,
  sanitizeCodexResponsesBody,
  collectCodexCustomToolNames,
  wrapUpstreamResponseForCodexMcp,
} from '../src/sanitize-codex-responses.ts';

test('native Codex keeps custom exec format and function namespaces for dispatch', () => {
  const tools = [
    { type: 'custom', name: 'exec', format: { type: 'text' } },
    {
      type: 'namespace',
      name: 'functions',
      tools: [
        { type: 'function', name: 'exec_command', parameters: { type: 'object', properties: {} } },
      ],
    },
  ];
  const result = sanitizeCodexResponsesBody(
    Buffer.from(
      JSON.stringify({
        tools: [tools[0]],
        input: [{ type: 'additional_tools', tools: [tools[1]] }],
      })
    ),
    { preserveNativeTools: true }
  );
  const payload = JSON.parse(result.body.toString());
  assert.deepEqual(payload.tools, tools);
  assert.deepEqual(payload.input, []);
  assert.equal(result.rewrite.flattenedNamespaceCount, 0);
});

test('hoists Codex additional_tools input items onto top-level tools', () => {
  const result = sanitizeCodexResponsesBody(
    Buffer.from(
      JSON.stringify({
        model: 'gpt-5.6-sol',
        tools: [{ type: 'function', name: 'existing' }],
        input: [
          {
            type: 'additional_tools',
            role: 'developer',
            tools: [{ type: 'function', name: 'p1_system' }],
          },
          { type: 'message', role: 'user', content: 'continue' },
        ],
      })
    )
  );

  assert.equal(result.rewrite.applied, true);
  assert.equal(result.rewrite.droppedAdditionalToolsItems, 1);
  assert.equal(result.rewrite.hoistedToolCount, 1);
  const payload = JSON.parse(result.body.toString('utf8')) as {
    input: Array<{ type?: string }>;
    tools: Array<{ name?: string }>;
  };
  assert.equal(payload.input[0]?.type, 'message');
  assert.deepEqual(
    payload.input.map(item => item.type),
    ['message']
  );
  assert.deepEqual(
    payload.tools.map(tool => tool.name),
    ['existing', 'p1_system']
  );
  assert.deepEqual((payload.tools[1] as { parameters?: unknown }).parameters, {
    type: 'object',
    properties: {},
  });
});

test('rewrites Codex history aliases the backend rejects', () => {
  const result = sanitizeCodexResponsesBody(
    Buffer.from(
      JSON.stringify({
        input: [
          { type: 'context_compaction', encrypted_content: 'abc' },
          { type: 'local_shell_call', call_id: 'call_1', action: { command: ['ls'] } },
          {
            type: 'agent_message',
            content: [{ type: 'output_text', text: 'working' }],
          },
        ],
      })
    )
  );

  const payload = JSON.parse(result.body.toString('utf8')) as {
    input: Array<{ type?: string; role?: string }>;
  };
  assert.deepEqual(
    payload.input.map(item => item.type),
    ['compaction', 'shell_call', 'message']
  );
  assert.equal(payload.input[2]?.role, 'assistant');
});

test('flattens namespace tools so tool_choice still has a tools array', () => {
  const result = sanitizeCodexResponsesBody(
    Buffer.from(
      JSON.stringify({
        model: 'gpt-5.6-sol',
        tool_choice: 'auto',
        tools: [
          {
            type: 'namespace',
            name: 'p1',
            description: 'Aglit tools',
            tools: [
              { type: 'function', name: 'p1_task', parameters: { type: 'object', properties: {} } },
            ],
          },
        ],
        input: [{ type: 'message', role: 'user', content: 'continue' }],
      })
    )
  );

  assert.equal(result.rewrite.applied, true);
  assert.equal(result.rewrite.flattenedNamespaceCount, 1);
  const payload = JSON.parse(result.body.toString('utf8')) as {
    tool_choice?: unknown;
    tools: Array<{ type?: string; name?: string }>;
  };
  assert.equal(payload.tool_choice, 'auto');
  assert.deepEqual(
    payload.tools.map(tool => [tool.type, tool.name]),
    [['function', 'p1_task']]
  );
});

test('rewrites custom tools to function so Codex deserialize succeeds', () => {
  const result = sanitizeCodexResponsesBody(
    Buffer.from(
      JSON.stringify({
        tool_choice: 'auto',
        tools: [{ type: 'custom', name: 'p1_system', description: 'System' }],
        input: [{ type: 'message', role: 'user', content: 'continue' }],
      })
    )
  );
  const payload = JSON.parse(result.body.toString('utf8')) as {
    tools: Array<{ type?: string; name?: string; parameters?: unknown }>;
  };
  assert.equal(payload.tools[0]?.type, 'function');
  assert.equal(payload.tools[0]?.name, 'p1_system');
  assert.deepEqual((payload.tools[0]?.parameters as { required: string[] }).required, ['input']);
});

test('fallback restores custom exec raw input and preserves JSON function calls', async () => {
  const custom = collectCodexCustomToolNames(
    Buffer.from(
      JSON.stringify({
        tools: [
          { type: 'custom', name: 'exec' },
          { type: 'function', name: 'p1_terminal' },
        ],
      })
    )
  );
  const events = [
    {
      type: 'response.output_item.added',
      item: { id: 'fc_call_1', type: 'function_call', name: 'exec', arguments: '' },
    },
    {
      type: 'response.function_call_arguments.delta',
      item_id: 'fc_call_1',
      delta: '{"input":',
    },
    {
      type: 'response.function_call_arguments.done',
      item_id: 'fc_call_1',
      arguments: JSON.stringify({ input: 'text(await tools.exec_command({cmd:"pwd"}));' }),
    },
    {
      type: 'response.output_item.done',
      item: {
        id: 'fc_call_1',
        type: 'function_call',
        name: 'exec',
        arguments: JSON.stringify({ input: 'text(await tools.exec_command({cmd:"pwd"}));' }),
      },
    },
    {
      type: 'response.output_item.done',
      item: { type: 'function_call', name: 'p1_terminal', arguments: '{"action":"list"}' },
    },
    { type: 'response.function_call_arguments.delta', item_id: 'item_2', delta: '{"action"' },
  ];
  const upstream = new Response(events.map(event => 'data: ' + JSON.stringify(event)).join('\n\n'));
  const output = await wrapUpstreamResponseForCodexMcp(upstream, custom).text();
  const restored = output
    .split('\n')
    .filter(line => line.startsWith('data: '))
    .map(line => JSON.parse(line.slice(6)));
  assert.equal(restored[0].item.type, 'custom_tool_call');
  assert.equal(restored[0].item.id, 'ctc_call_1');
  assert.equal(restored[1].type, 'response.custom_tool_call_input.done');
  assert.equal(restored[1].item_id, 'ctc_call_1');
  assert.equal(restored[1].input, 'text(await tools.exec_command({cmd:"pwd"}));');
  assert.equal(restored[2].item.input, restored[1].input);
  assert.equal(restored[2].item.id, 'ctc_call_1');
  assert.equal(restored[3].item.type, 'function_call');
  assert.equal(restored[4].type, 'response.function_call_arguments.delta');
});

test('clears tool_choice when sanitizing leaves no tools', () => {
  const result = sanitizeCodexResponsesBody(
    Buffer.from(
      JSON.stringify({
        tool_choice: 'required',
        tools: [{ type: 'namespace', name: 'empty', description: 'none', tools: [] }],
        input: [{ type: 'message', role: 'user', content: 'continue' }],
      })
    )
  );
  const payload = JSON.parse(result.body.toString('utf8')) as {
    tool_choice?: unknown;
    tools: unknown[];
  };
  assert.equal(result.rewrite.clearedToolChoice, true);
  assert.equal(payload.tool_choice, undefined);
  assert.deepEqual(payload.tools, []);
});

test('Grok/GLM fallback also strips additional_tools from Codex resume bodies', () => {
  const rewritten = rewriteInferenceBodyForFallback(
    Buffer.from(
      JSON.stringify({
        model: 'gpt-5.6-sol',
        input: [
          {
            type: 'additional_tools',
            tools: [{ type: 'function', name: 'p1_task' }],
          },
          { type: 'message', role: 'user', content: 'hello' },
        ],
      })
    ),
    'grok-4.6'
  );
  const payload = JSON.parse(rewritten.body.toString('utf8')) as {
    model: string;
    input: Array<{ type?: string }>;
    tools: Array<{ name?: string }>;
  };
  assert.equal(payload.model, 'grok-4.6');
  assert.deepEqual(
    payload.input.map(item => item.type),
    ['message']
  );
  assert.equal(payload.tools[0]?.name, 'p1_task');
});

test('rewrites GLM/Codex function_call items back to custom_tool_call for MCP dispatch', () => {
  const rewritten = rewriteResponsesPayloadForCodexMcp({
    type: 'response.output_item.added',
    item: {
      id: 'fc_call_1',
      type: 'function_call',
      name: 'p1_system',
      call_id: 'call_1',
      arguments: '{"action":"set_chat_title","title":"Diagnose stalled tasks"}',
    },
  }) as {
    item: { id?: string; type?: string; name?: string; input?: string; arguments?: string };
  };
  assert.equal(rewritten.item.type, 'custom_tool_call');
  assert.equal(rewritten.item.id, 'ctc_call_1');
  assert.equal(rewritten.item.name, 'p1_system');
  assert.equal(
    rewritten.item.input,
    '{"action":"set_chat_title","title":"Diagnose stalled tasks"}'
  );
  const sse = rewriteResponsesSseText(
    'data: {"type":"response.function_call_arguments.delta","delta":"{\\"action\\":\\"speak\\"}"}\n\n'
  );
  assert.match(sse, /custom_tool_call_input\.delta/);
  const leftAlone = rewriteResponsesPayloadForCodexMcp({
    type: 'function_call',
    name: 'web_search',
    arguments: '{}',
  }) as { type?: string };
  assert.equal(leftAlone.type, 'function_call');
  const rawJsonLine = rewriteResponsesSseText(
    '{"type":"function_call","name":"p1_employee","arguments":"{\\"action\\":\\"list\\"}"}\n'
  );
  assert.match(rawJsonLine, /custom_tool_call/);
  const prefixed = rewriteResponsesPayloadForCodexMcp({
    type: 'function_call',
    name: 'mcp__aglit-aglit-mike-agent__p1_system',
    arguments: '{"action":"set_chat_title"}',
  }) as { type?: string; input?: string };
  assert.equal(prefixed.type, 'custom_tool_call');
  assert.equal(prefixed.input, '{"action":"set_chat_title"}');
});

test('normalizes persisted custom-tool ids before proxying a continued turn', () => {
  const result = sanitizeCodexResponsesBody(
    Buffer.from(
      JSON.stringify({
        input: [
          {
            id: 'fc_call_existing',
            type: 'custom_tool_call',
            name: 'p1_system',
            input: '{"action":"speak"}',
          },
        ],
      })
    )
  );
  const payload = JSON.parse(result.body.toString('utf8')) as {
    input: Array<{ id?: string }>;
  };
  assert.equal(payload.input[0]?.id, 'ctc_call_existing');
});
