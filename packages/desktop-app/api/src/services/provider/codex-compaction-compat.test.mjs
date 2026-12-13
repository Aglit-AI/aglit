import test from 'node:test';
import assert from 'node:assert/strict';
import { require as loadTS } from 'tsx/cjs/api';
const { codexCompactionSummaryRequest, readCodexCompactionSummary, codexCompactionEvents, restoreCodexCompactionInput } =
  loadTS('./codex-compaction-compat.ts', import.meta.url);

const response = { id: 'resp_1', status: 'completed', usage: { output_tokens: 4 },
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Résumé ✓' }] }] };
const expected = { id: response.id, summary: 'Résumé ✓', usage: response.usage };
const headers = { 'Content-Type': 'text/event-stream; charset=utf-8' };
test('full and shortened summaries work with a streaming-only provider', async () => {
  for (const trimmed of [false, true]) {
    const request = codexCompactionSummaryRequest('example', [], 'connection', trimmed);
    assert.equal(request.stream, true, 'Stream must be set to true');
    assert.equal(request.store, false);
    assert.equal(request.connection_id, 'connection');
    const bytes = new TextEncoder().encode('data: {"type":"response.created"}\r\n\r\n' +
      'event: response.completed\r\ndata: ' + JSON.stringify({type:'response.completed',response}) +
      '\r\n\r\ndata: [DONE]\r\n\r\n');
    const body = new ReadableStream({start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    }});
    const result = await readCodexCompactionSummary(new Response(body, { headers }));
    assert.deepEqual(result, expected);
    const events = await codexCompactionEvents(result).text();
    const item = JSON.parse(events.split('\n')[0].slice(6)).item;
    assert.ok(restoreCodexCompactionInput([item])[0].content[0].text.endsWith(expected.summary));
  }
});

test('ordinary JSON still works and partial events never become summaries', async () => {
  assert.deepEqual(await readCodexCompactionSummary(Response.json(response)), expected);
  for (const type of ['response.failed','response.incomplete','response.output_text.delta']) {
    const result = await readCodexCompactionSummary(new Response('data: ' +
      JSON.stringify({type, response}) + '\n\n', {headers}));
    assert.ok(result.reason);
  }
  const limited = new Response('retry', { status: 429 });
  assert.equal((await readCodexCompactionSummary(limited)).upstream, limited);
});
