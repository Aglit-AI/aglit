import { getToolSchema } from '@aglit-ai/types';

describe('p1_android schema exposure', () => {
  it('exposes one canonical duration-aware mobile device tool', () => {
    const schema = getToolSchema('p1_android');
    expect(schema?.displayName).toBe('Android');
    const actionSchema = schema?.inputSchema?.properties?.action as
      | { enum?: unknown[] }
      | undefined;
    expect(actionSchema?.enum).toEqual(
      expect.arrayContaining([
        'status',
        'list',
        'screenshot',
        'stream',
        'lock',
        'wake',
        'unlock',
        'install',
        'launch',
        'tap',
        'type',
        'swipe',
        'press',
        'source',
      ])
    );
    expect(JSON.stringify(schema?.inputSchema)).toContain('duration');
  });
});
