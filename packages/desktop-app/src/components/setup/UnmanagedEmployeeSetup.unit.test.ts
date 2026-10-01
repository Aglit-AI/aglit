import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { UnmanagedEmployeeSetup } from '../../../../shared-ui/src/components/UnmanagedEmployeeSetup';

const props = {
  hardwareDisplayName: 'MacBook Pro M1',
  ownerEmail: 'owner@example.com',
  providerOptions: [
    { value: 'codex' as const, label: 'Codex', models: ['gpt-6-astra', 'gpt-5.5'] },
    { value: 'grok' as const, label: 'Grok', models: ['grok-4.6'] },
    { value: 'claude' as const, label: 'Claude', models: ['claude-opus-4-6'] },
  ],
  onSubmit: async () => undefined,
};

describe('unmanaged employee setup', () => {
  it('keeps hardware identity separate and remote access off', () => {
    const html = renderToStaticMarkup(createElement(UnmanagedEmployeeSetup, props));
    expect(html).toContain('MacBook Pro M1');
    expect(html).toContain('Employee name');
    expect(html).toContain('owner@example.com');
    expect(html).not.toContain('Local only · Anywhere Access off');
    expect(html).toContain('checked="" value="vm"');
    expect(html).toContain('What device would you like your virtual employee to control?');
    expect(html).toContain('Virtual Machine');
    expect(html).toContain('On Device');
    expect(html).toContain('value="none"');
    expect(html).not.toContain('On Device is not isolated.');
    expect(html).toContain('does not grant access or send invitations');
    expect(html).toContain(
      'Protected owner vault binding and local configuration are not available yet'
    );
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('claude-opus-4-6');
    expect(html).not.toContain('Shared folders');
    expect(html).not.toContain('Website restrictions');
  });

  it('shows shared folders only when host support is explicit', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, { ...props, onChooseSharedFolders: async () => [] })
    );
    expect(html).toContain('Shared folders');
  });

  it('warns when the explicit on-device mode is selected', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, { ...props, initialExecutionTarget: 'host' })
    );
    expect(html).toContain('checked="" value="host"');
    expect(html).toContain('On Device is not isolated.');
    expect(html).toContain('never falls back to it automatically');
    expect(html).not.toContain('Host settings unchanged');
    expect(html).toContain('On Device setup is unavailable');
    expect(html).not.toContain('Local only · Anywhere Access off');
  });

  it('only enables on-device submission after host readiness and local-only access are verified', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, {
        ...props,
        initialExecutionTarget: 'host',
        onDeviceAvailable: true,
      })
    );
    expect(html).not.toContain('On Device setup is unavailable');
    expect(html).not.toContain('Host settings unchanged');
  });

  it('offers sign-in without local setup fields or submission for None', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, { ...props, initialExecutionTarget: 'none' })
    );
    expect(html).toContain('checked="" value="none"');
    expect(html).toContain('Sign in to connect devices');
    expect(html).toContain('Sign-in is unavailable in this host.');
    expect(html).not.toContain('Employee name');
    expect(html).not.toContain('Set up locally');
    expect(html).not.toContain('Owner-bound provider accounts');
  });

  it('only lists owner vault references and keeps model choices unavailable until registration', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, {
        ...props,
        configurationAvailable: true,
        availableProviderAccounts: [
          {
            id: 'owner-codex-1',
            provider: 'codex',
            models: ['gpt-6-astra'],
            label: 'Primary',
            ownerEmail: props.ownerEmail,
          },
          {
            id: 'owner-codex-2',
            provider: 'codex',
            models: ['gpt-5.5'],
            label: 'Backup',
            ownerEmail: props.ownerEmail,
          },
          {
            id: 'other-grok',
            provider: 'grok',
            models: ['grok-4.6'],
            label: 'Private',
            ownerEmail: 'other@example.com',
          },
        ],
      })
    );
    expect(html).toContain('Primary');
    expect(html).toContain('Backup');
    expect(html).not.toContain('Private');
    expect(html).not.toContain('gpt-6-astra');
    expect(html).not.toContain('claude-opus-4-6');
    expect(html).toContain('Add a registered provider account');
  });

  it('offers only registered-provider models and prefers the canonical Codex default', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, {
        ...props,
        configurationAvailable: true,
        initialProviderAccountIds: ['codex-1', 'codex-2', 'other-claude'],
        availableProviderAccounts: [
          {
            id: 'codex-1',
            provider: 'codex',
            models: ['gpt-6-astra'],
            label: 'Primary',
            ownerEmail: props.ownerEmail,
          },
          {
            id: 'codex-2',
            provider: 'codex',
            models: ['gpt-5.5'],
            label: 'Backup',
            ownerEmail: props.ownerEmail,
          },
          {
            id: 'other-claude',
            provider: 'grok',
            models: ['grok-4.6'],
            label: 'Other owner',
            ownerEmail: 'other@example.com',
          },
        ],
      })
    );
    expect(html).toContain('Default · gpt-6-astra');
    expect(html).toContain('Codex · gpt-5.5');
    expect(html).toContain('Remove Primary from setup');
    expect(html).toContain('Remove Backup from setup');
    expect(html).not.toContain('grok-4.6');
    expect(html).not.toContain('claude-opus-4-6');
    expect(html).not.toContain('Other owner');
  });
});
