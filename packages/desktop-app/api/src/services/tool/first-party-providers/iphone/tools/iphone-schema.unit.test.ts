import { getToolSchema } from '@aglit-ai/types';

describe('p1_iphone schema exposure', () => {
  it('exposes every implemented physical-device QA action', () => {
    const schema = getToolSchema('p1_iphone');
    const actionSchema = schema?.inputSchema?.properties?.action as
      | { enum?: unknown[] }
      | undefined;

    expect(actionSchema?.enum).toEqual(
      expect.arrayContaining([
        'diagnose',
        'screenshot_series',
        'launch_dev_client',
        'start_metro_proxy',
        'tap_and_watch',
        'set_value',
      ])
    );
  });

  it('keeps non-mutating diagnostics discoverable as read-only actions', () => {
    const schema = getToolSchema('p1_iphone');

    expect(schema?.isReadOnly).toEqual(expect.arrayContaining(['diagnose']));
  });
});
