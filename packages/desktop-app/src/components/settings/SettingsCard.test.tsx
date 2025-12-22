import { describe, expect, it } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { SettingsCard } from './SettingsCard';
import type { ReactElement } from 'react';

const renderCard = async (element: ReactElement) => {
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

describe('SettingsCard', () => {
  it('renders the title, icon, body, and footer', async () => {
    const { host, cleanup } = await renderCard(
      <SettingsCard
        icon={<span>Icon</span>}
        title="Workspace"
        statusSlot={<span>Status</span>}
        footer={<button type="button">Action</button>}
      >
        <p>Card body</p>
      </SettingsCard>
    );

    expect(host.textContent).toContain('Workspace');
    expect(host.textContent).toContain('Icon');
    expect(host.textContent).toContain('Status');
    expect(host.textContent).toContain('Card body');
    expect(host.textContent).toContain('Action');

    await cleanup();
  });

  it('applies container and content class names', async () => {
    const { host, cleanup } = await renderCard(
      <SettingsCard
        icon={<span>Icon</span>}
        title="Workspace"
        className="outer-class"
        contentClassName="content-class"
        bodyClassName="body-class"
      >
        <p>Card body</p>
      </SettingsCard>
    );

    const section = host.querySelector('section');
    const container = host.querySelector('section > div');
    const body = host.querySelector('.body-class');

    expect(section?.className).toBe('outer-class');
    expect(container?.className).toContain('content-class');
    expect(body?.className).toContain('body-class');

    await cleanup();
  });
});