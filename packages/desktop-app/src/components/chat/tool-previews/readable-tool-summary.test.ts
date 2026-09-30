import { readableToolSummary, resolveToolResponsePreviewSummary } from './readable-tool-summary';

describe('readable tool summaries', () => {
  it('extracts backend prose from serialized MCP results without internal fields', () => {
    expect(
      readableToolSummary({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              result: { message: 'Saved the document.', sessionId: 'private-session' },
              toolExecutionId: 'internal-execution',
            }),
          },
        ],
      })
    ).toBe('Saved the document.');
  });

  it('does not display metadata-only or truncated JSON payloads', () => {
    expect(
      readableToolSummary({
        status: 'completed',
        sessionId: 'private',
        _meta: { message: 'debug' },
      })
    ).toBeNull();
    expect(readableToolSummary('{"toolExecutionId":"internal"')).toBeNull();
  });

  it('keeps error details ahead of success prose and removes execution annotations', () => {
    expect(
      readableToolSummary({ error: { message: 'Document is read-only.' }, summary: 'Saved' })
    ).toBe('Document is read-only.');
    expect(readableToolSummary('Saved.\n\n[Tool Execution ID: internal]')).toBe('Saved.');
  });

  it('preserves plain text and bounds deeply nested payloads', () => {
    expect(readableToolSummary('[Done] Saved the document.')).toBe('[Done] Saved the document.');
    const cyclic: { result?: unknown } = {};
    cyclic.result = cyclic;
    expect(readableToolSummary(cyclic)).toBeNull();
  });

  it('hides appended machine JSON while preserving its human summary', () => {
    expect(
      readableToolSummary('Found 28 tools with full schemas:\n\n{"tools":[{"name":"p1_browser"}]}')
    ).toBe('Found 28 tools with full schemas:');
  });

  it('replaces legacy success boilerplate with a compact structured status', () => {
    expect(
      readableToolSummary(
        'Tool execution successful:\n\n' +
          JSON.stringify({
            success: true,
            action: 'get_run',
            activity: {
              status: 'available',
              observed_at: '2026-09-21T11:56:01.687Z',
            },
          })
      )
    ).toBe('Status: Available');
  });

  it('summarizes a current run with durable status and the latest employee update', () => {
    expect(
      readableToolSummary({
        success: true,
        action: 'get_run',
        activity: {
          status: 'available',
          messages: [
            { role: 'assistant', text: 'Older update.' },
            { role: 'user', text: 'Please continue.' },
            { role: 'assistant', text: 'The phone bridge is healthy.' },
          ],
        },
        run: { status: 'running' },
        durable_state: { status: 'running' },
      })
    ).toBe('Running — The phone bridge is healthy.');
  });

  it('prioritizes audited progress over a presentation-only reason', () => {
    expect(
      resolveToolResponsePreviewSummary(
        {
          success: true,
          action: 'get_run',
          activity: {
            status: 'available',
            messages: [{ role: 'assistant', text: 'Provider is responding.' }],
          },
          run: { status: 'running' },
        },
        'Verify provider progress'
      )
    ).toBe('Running — Provider is responding.');
    expect(
      resolveToolResponsePreviewSummary(
        { success: true, action: 'get_run' },
        'Verify provider progress'
      )
    ).toBe('Verify provider progress');
  });

  it('reads terminal output instead of substituting a presentation reason', () => {
    expect(
      resolveToolResponsePreviewSummary({ output: 'PASS focused regression' }, 'Run tests')
    ).toBe('PASS focused regression');
  });
});
