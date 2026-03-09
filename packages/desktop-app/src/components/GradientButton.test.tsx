import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { GradientButton } from './GradientButton';

const renderButton = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  const button = host.querySelector('button') as HTMLButtonElement | null;

  return {
    button,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe('GradientButton', () => {
  it('renders children and default sizing', async () => {
    const { button, cleanup } = await renderButton(<GradientButton>Press</GradientButton>);

    expect(button).not.toBeNull();
    expect(button?.textContent).toBe('Press');
    expect(button?.type).toBe('button');
    expect(button?.className).toContain('px-3.5');
    expect(button?.className).toContain('py-2');
    expect(button?.className).toContain('rounded-lg');

    await cleanup();
  });

  it('prevents clicks when disabled', async () => {
    const onClick = jest.fn();
    const { button, cleanup } = await renderButton(
      <GradientButton disabled={true} onClick={onClick}>
        Disabled
      </GradientButton>
    );

    expect(button?.disabled).toBe(true);
    expect(button?.className).toContain('cursor-not-allowed');

    button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClick).not.toHaveBeenCalled();

    await cleanup();
  });

  it('applies variant, size, and className', async () => {
    const { button, cleanup } = await renderButton(
      <GradientButton variant="secondary" size="sm" className="extra-class">
        Small
      </GradientButton>
    );

    expect(button?.className).toContain('px-2.5');
    expect(button?.className).toContain('text-xs');
    expect(button?.className).toContain('extra-class');

    await cleanup();
  });
});
