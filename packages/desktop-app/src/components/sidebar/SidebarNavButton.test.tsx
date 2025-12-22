import { describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { SidebarNavButton } from './SidebarNavButton';
import type { ReactElement } from 'react';

const TestIcon = ({ className }: { className?: string }) => (
  <svg className={className} data-testid="icon" />
);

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

describe('SidebarNavButton', () => {
  it('renders label, trailing, and badge when expanded', async () => {
    const { host, cleanup } = await renderButton(
      <SidebarNavButton
        collapsed={false}
        icon={TestIcon}
        label="Dashboard"
        trailing={<span>Trail</span>}
        badge={<span>Badge</span>}
      />
    );

    expect(host.textContent).toContain('Dashboard');
    expect(host.textContent).toContain('Trail');
    expect(host.textContent).toContain('Badge');

    await cleanup();
  });

  it('hides label and trailing content when collapsed', async () => {
    const { host, cleanup } = await renderButton(
      <SidebarNavButton
        collapsed={true}
        icon={TestIcon}
        label="Hidden"
        trailing={<span>Trail</span>}
      />
    );

    expect(host.textContent).not.toContain('Hidden');
    expect(host.textContent).not.toContain('Trail');

    await cleanup();
  });

  it('fires click handler and applies active styling', async () => {
    const onClick = jest.fn();
    const { host, cleanup } = await renderButton(
      <SidebarNavButton
        collapsed={false}
        icon={TestIcon}
        label="Active"
        active={true}
        onClick={onClick}
      />
    );

    const button = host.querySelector('button');
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onClick).toHaveBeenCalled();
    expect(button?.className).toContain('bg-slate-800/90');

    await cleanup();
  });
});