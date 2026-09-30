import {
  projectToolExecutionsForChat,
  resolveAuditedToolPreviewResult,
} from './tool-execution-projection';

describe('tool execution chat projection', () => {
  it('keeps full payloads only for explicit detail hydration', () => {
    const execution = {
      id: 'tool-1',
      toolName: 'p1_browser',
      arguments: { action: 'view', html: 'x'.repeat(20_000) },
      result: { content: Array.from({ length: 40 }, (_, index) => ({ index })) },
      metadata: { appIcon: '/browser.svg' },
      fullToolData: { request: { large: 'y'.repeat(20_000) } },
    } as any;

    const [summary] = projectToolExecutionsForChat([execution], false);
    expect(summary).not.toHaveProperty('fullToolData');
    expect((summary.arguments as any).html.length).toBeLessThan(10_000);
    expect((summary.arguments as any).html).not.toContain('Additional tool data');
    expect(JSON.stringify(summary)).not.toContain('omitted');
    expect((summary.result as any).content).toHaveLength(24);
    expect(summary.metadata).toMatchObject({
      appIcon: '/browser.svg',
      projectionTruncated: true,
    });

    expect(projectToolExecutionsForChat([execution], true)[0]).toBe(execution);
  });

  it('recovers persisted audited progress but rejects presentation-only receipts', () => {
    const execution = {
      result: { success: true, action: 'get_run' },
      metadata: { result: 'Verify provider progress' },
      fullToolData: {
        response: {
          _meta: {
            result: {
              activity: { messages: [{ role: 'assistant', text: 'Provider is responding.' }] },
              run: { status: 'running' },
            },
          },
        },
      },
    } as any;
    expect(resolveAuditedToolPreviewResult(execution)).toEqual(
      execution.fullToolData.response._meta.result
    );
    expect(
      resolveAuditedToolPreviewResult({ ...execution, fullToolData: undefined, metadata: {} })
    ).toBeUndefined();
  });
});
