import { describe, expect, it } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { DocsButton } from './DocsButton';
import type { ReactElement } from 'react';

const renderButton = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe('DocsButton', () => {
  it('renders the default label and header variant classes', async () => {
    // Header variant should include the header styles and "Docs" label.
    const { host, cleanup } = await renderButton(<DocsButton variant="header" />);

    const button = host.querySelector('button');
    expect(button?.textContent).toContain('Docs');
    expect(button?.className).toContain('border-slate-700/60');

    await cleanup();
  });

  it('accepts custom label and title', async () => {
    // Custom labels should override the default.
    const { host, cleanup } = await renderButton(
      <DocsButton label="Documentation" title="View docs" />
    );

    const button = host.querySelector('button');
    expect(button?.textContent).toContain('Documentation');
    expect(button?.getAttribute('title')).toBe('View docs');

    await cleanup();
  });
});