import { projectToolExecutionsForChat } from './tool-execution-projection';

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
});
