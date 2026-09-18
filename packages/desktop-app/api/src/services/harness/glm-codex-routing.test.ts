import { resolveModelInvocationHarnessId } from './harness';

describe('temporary GLM Codex routing', () => {
  it.each(['glm-5.3-flash-cloudflare', '@cf/zai-org/glm-5.3-flash'])(
    'routes %s through the retained Codex provider even in an old Hermes session',
    model => {
      expect(resolveModelInvocationHarnessId(model, undefined, 'hermes')).toBeNull();
      expect(resolveModelInvocationHarnessId(model, 'hermes', { harness: 'hermes' })).toBeNull();
    }
  );

  it('preserves non-GLM harness selection', () => {
    expect(resolveModelInvocationHarnessId('gpt-5.6-sol', 'codex', 'hermes')).toBeNull();
    expect(resolveModelInvocationHarnessId('gpt-5.6-sol', 'hermes')).toBe('hermes');
    expect(resolveModelInvocationHarnessId(undefined, undefined)).toBe('hermes');
  });
});
