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
    expect(html).toContain('Run on this Mac');
    expect(html).not.toContain('Test mode is not isolated.');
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

  it('warns when the explicit host test mode is selected', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, { ...props, initialExecutionTarget: 'host-test' })
    );
    expect(html).toContain('checked="" value="host-test"');
    expect(html).toContain('Test mode is not isolated.');
    expect(html).toContain('never falls back to it automatically');
    expect(html).toContain('Host settings unchanged');
    expect(html).toContain('Host test setup is unavailable');
    expect(html).not.toContain('Local only · Anywhere Access off');
  });

  it('only enables host-test submission after host readiness and local-only access are verified', () => {
    const html = renderToStaticMarkup(
      createElement(UnmanagedEmployeeSetup, {
        ...props,
        initialExecutionTarget: 'host-test',
        hostTestAvailable: true,
      })
    );
    expect(html).not.toContain('Host test setup is unavailable');
    expect(html).toContain('Host settings unchanged');
  });
});
