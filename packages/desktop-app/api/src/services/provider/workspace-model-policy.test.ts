/// <reference types="jest" />

import { resolveWorkspaceModelPolicy } from './workspace-model-policy';

describe('resolveWorkspaceModelPolicy', () => {
  it('defaults managers to GPT-6.1 Sol medium', () => {
    expect(resolveWorkspaceModelPolicy(undefined, 'manager-agent', 'manager')).toMatchObject({
      model: 'gpt-6.1-sol',
      reasoningEffort: 'medium',
    });
  });
  it('defaults unconfigured employees to GPT-6.1 Sol medium', () => {
    expect(resolveWorkspaceModelPolicy(undefined, 'employee-agent')).toEqual({
      model: 'gpt-6.1-sol',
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
