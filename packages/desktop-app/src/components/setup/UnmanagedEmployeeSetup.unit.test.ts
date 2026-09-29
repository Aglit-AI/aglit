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
    expect(html).toContain('Choose folders');
  });
});
