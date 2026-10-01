import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { UnmanagedEmployeeSetup } from '../../../../shared-ui/src/components/UnmanagedEmployeeSetup';

const props = {
  hardwareDisplayName: 'MacBook Pro M1',
  ownerEmail: 'owner@example.com',
  providerOptions: [{ value: 'codex' as const, label: 'Codex', models: ['model-a'] }],
  onSubmit: async () => undefined,
};

describe('unmanaged employee setup', () => {
  it('keeps hardware identity separate and remote access off', () => {
    const html = renderToStaticMarkup(createElement(UnmanagedEmployeeSetup, props));
    expect(html).toContain('MacBook Pro M1');
    expect(html).toContain('Employee name');
    expect(html).toContain('owner@example.com');
    expect(html).toContain('Local only · Anywhere Access off');
    expect(html).toContain('checked="" value="vm"');
    expect(html).toContain('What device would you like your virtual employee to control?');
    expect(html).toContain('Virtual Machine');
    expect(html).toContain('On Device');
    expect(html).toContain('value="none"');
    expect(html).not.toContain('On Device is not isolated.');
    expect(html).toContain('required=""');
    expect(html).toContain('does not grant access or send invitations');
    expect(html).toContain('Credential sharing is unavailable');
    expect(html).not.toContain('Shared folders');
    expect(html).not.toContain('Website restrictions');
  });

  it('shows shared folders only when host support is explicit', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, { ...props, onChooseSharedFolders: async () => [] })
    );
    expect(html).toContain('Shared folders');
  });

  it('warns when the explicit on-device mode is selected without changing setup fields', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, { ...props, initialExecutionTarget: 'host' })
    );
    expect(html).toContain('checked="" value="host"');
    expect(html).toContain('On Device is not isolated.');
    expect(html).toContain('never falls back to it automatically');
    expect(html).toContain('Host settings unchanged');
    expect(html).toContain('On Device setup is unavailable');
    expect(html).toContain('Agent system prompt');
    expect(html).toContain('Import skills');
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
    expect(html).toContain('Host settings unchanged');
  });

  it('offers sign-in without any local setup fields or submission when none is selected', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, { ...props, initialExecutionTarget: 'none' })
    );
    expect(html).toContain('checked="" value="none"');
    expect(html).toContain('Sign in to connect devices');
    expect(html).toContain('Sign-in is unavailable in this host.');
    expect(html).not.toContain('Employee name');
    expect(html).not.toContain('Set up locally');
    expect(html).not.toContain('Import skills');
  });
});
