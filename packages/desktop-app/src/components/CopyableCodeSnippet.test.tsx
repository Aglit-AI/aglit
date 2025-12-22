import { describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { CopyableCodeSnippet } from './CopyableCodeSnippet';
import type { ReactElement } from 'react';

const renderSnippet = async (element: ReactElement) => {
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

describe('CopyableCodeSnippet', () => {
  it('renders code with the language class', async () => {
    const { host, cleanup } = await renderSnippet(
      <CopyableCodeSnippet code="echo hi" language="bash" />
    );

    const code = host.querySelector('code');
    expect(code?.textContent).toBe('echo hi');
    expect(code?.className).toContain('language-bash');

    await cleanup();
  });

  it('copies to clipboard and toggles the button label', async () => {
    jest.useFakeTimers();

    const writeText = jest.fn<(text: string) => Promise<void>>().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const { host, cleanup } = await renderSnippet(
      <CopyableCodeSnippet code="pnpm run dev" language="bash" />
    );

    const button = host.querySelector('button');
    expect(button?.textContent).toBe('Copy');

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('pnpm run dev');
    expect(button?.textContent).toBe('Copied');

    await act(async () => {
      jest.advanceTimersByTime(2000);
    });

    expect(button?.textContent).toBe('Copy');

    await cleanup();
    jest.useRealTimers();
  });
});
