import { describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { SidebarCollapsibleSection } from './SidebarCollapsibleSection';
import type { ReactElement } from 'react';

const TestIcon = ({ className }: { className?: string }) => (
  <svg className={className} data-testid="icon" />
);

const renderSection = async (element: ReactElement) => {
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

describe('SidebarCollapsibleSection', () => {
  it('renders items when expanded and not collapsed', async () => {
    const onToggle = jest.fn();
    const { host, cleanup } = await renderSection(
      <SidebarCollapsibleSection
        collapsed={false}
        label="Tools"
        icon={TestIcon}
        expanded={true}
        onToggle={onToggle}
        items={[
          { key: 'one', label: 'Item One', icon: TestIcon, onClick: jest.fn() },
          { key: 'two', label: 'Item Two', icon: TestIcon, onClick: jest.fn() },
        ]}
      />
    );

    expect(host.textContent).toContain('Tools');
    expect(host.textContent).toContain('Item One');
    expect(host.textContent).toContain('Item Two');

    const chevron = host.querySelector('svg.rotate-180');
    expect(chevron).not.toBeNull();

    await cleanup();
  });

  it('hides nested labels when collapsed', async () => {
    const { host, cleanup } = await renderSection(
      <SidebarCollapsibleSection
        collapsed={true}
        label="Tools"
        icon={TestIcon}
        expanded={true}
        onToggle={jest.fn()}
        items={[{ key: 'one', label: 'Item One', icon: TestIcon, onClick: jest.fn() }]}
      />
    );

    expect(host.textContent).not.toContain('Tools');
    expect(host.textContent).not.toContain('Item One');

    await cleanup();
  });
});