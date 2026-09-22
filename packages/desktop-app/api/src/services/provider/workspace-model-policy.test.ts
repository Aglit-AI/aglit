/// <reference types="jest" />

import { resolveWorkspaceModelPolicy } from './workspace-model-policy';

describe('resolveWorkspaceModelPolicy', () => {
  it('never drops an unconfigured employee below medium reasoning', () => {
    expect(resolveWorkspaceModelPolicy(undefined, 'employee-agent')).toEqual({
      model: 'gpt-5.6-sol',
      reasoningEffort: 'medium',
    });
  });

  it('preserves higher manager and explicit policies', () => {
    expect(
      resolveWorkspaceModelPolicy(
        {
          defaults: { reasoningEffort: 'medium' },
          roleDefaults: { manager: { reasoningEffort: 'high' } },
        },
        'manager-agent',
        'manager'
      )
    ).toMatchObject({ reasoningEffort: 'high' });
    expect(
      resolveWorkspaceModelPolicy(undefined, 'employee-agent', 'ic', undefined, {
        reasoningEffort: 'xhigh',
      })
    ).toMatchObject({ reasoningEffort: 'xhigh' });
  });
});
