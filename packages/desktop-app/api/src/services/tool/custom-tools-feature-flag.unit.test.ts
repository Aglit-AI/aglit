import { getRoleToolActions } from '@aglit-ai/types';
import { areCustomToolsEnabled, isCustomToolIdentifier } from './custom-tools-feature-flag';

describe('retired custom tools', () => {
  it('cannot be re-enabled by a legacy environment override', () => {
    const previous = process.env.AGLIT_DISABLE_CUSTOM_TOOLS;
    try {
      for (const value of ['0', '1', undefined]) {
        if (value === undefined) delete process.env.AGLIT_DISABLE_CUSTOM_TOOLS;
        else process.env.AGLIT_DISABLE_CUSTOM_TOOLS = value;
        expect(areCustomToolsEnabled()).toBe(false);
      }
    } finally {
      if (previous === undefined) delete process.env.AGLIT_DISABLE_CUSTOM_TOOLS;
      else process.env.AGLIT_DISABLE_CUSTOM_TOOLS = previous;
    }
  });
  it.each(['ic', 'manager'] as const)(
    'rejects legacy custom identifiers for %s employees',
    role => {
      expect(getRoleToolActions(role, 'p1_custom')).toEqual([]);
      expect(getRoleToolActions(role, 'custom_web_gemini')).toEqual([]);
      expect(getRoleToolActions(role, ' custom_web_gemini ')).toEqual([]);
      expect(getRoleToolActions(role, 'p1_terminal')).toContain('list');
    }
  );
  it('recognizes the retired facade and action ids without disabling first-party tools', () => {
    expect(isCustomToolIdentifier('p1_custom')).toBe(true);
    expect(isCustomToolIdentifier('custom_web_gemini')).toBe(true);
    expect(isCustomToolIdentifier('p1_browser')).toBe(false);
  });
});
