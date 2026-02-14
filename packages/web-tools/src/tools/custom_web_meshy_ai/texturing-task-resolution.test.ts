import { __internal_resolveTexturingTaskResolution } from './main.ts';

describe('custom_web_meshy_ai texturing task resolution', () => {
  test('uses created task URL when available', () => {
    const result = __internal_resolveTexturingTaskResolution({
      createdUrl: 'https://app.meshy.ai/task/11111111-1111-4111-8111-111111111111',
      origin: 'https://app.meshy.ai',
      awaitMode: true,
    });

    expect(result.createdTaskId).toBe('11111111-1111-4111-8111-111111111111');
    expect(result.taskResolution).toBe('created_url');
  });

  test('falls back to newly discovered library snapshot task', () => {
    const result = __internal_resolveTexturingTaskResolution({
      createdUrl: undefined,
      createdSnapshot: {
        taskId: '22222222-2222-4222-8222-222222222222',
        url: 'https://app.meshy.ai/task/22222222-2222-4222-8222-222222222222',
      },
      origin: 'https://app.meshy.ai',
      awaitMode: true,
    });

    expect(result.createdTaskId).toBe('22222222-2222-4222-8222-222222222222');
    expect(result.taskResolution).toBe('library_snapshot');
  });

  test('does not fallback to source task and remains unresolved in start mode', () => {
    const result = __internal_resolveTexturingTaskResolution({
      createdUrl: undefined,
      origin: 'https://app.meshy.ai',
      awaitMode: false,
    });

    expect(result.createdTaskId).toBeUndefined();
    expect(result.taskResolution).toBe('unresolved');
  });

  test('throws in await mode when no new textured task is resolvable', () => {
    expect(() =>
      __internal_resolveTexturingTaskResolution({
        createdUrl: undefined,
        origin: 'https://app.meshy.ai',
        awaitMode: true,
      })
    ).toThrow(
      'Could not resolve the created Meshy task ID for texturing. Refusing to download an unrelated latest asset.'
    );
  });
});
