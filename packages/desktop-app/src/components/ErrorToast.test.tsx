import { describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { ErrorToastContainer } from './ErrorToast';
import type { ReactElement } from 'react';

const renderToast = async (element: ReactElement) => {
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

describe('ErrorToastContainer', () => {
  it('renders nothing when there are no errors', async () => {
    const { host, cleanup } = await renderToast(
      <ErrorToastContainer errors={[]} onRemoveError={jest.fn()} />
    );

    expect(host.innerHTML).toBe('');

    await cleanup();
  });

  it('renders an error message and allows manual dismiss', async () => {
    const onRemoveError = jest.fn();
    const { host, cleanup } = await renderToast(
      <ErrorToastContainer
        errors={[{ id: 'err-1', message: 'Something went wrong' }]}
        onRemoveError={onRemoveError}
      />
    );

    expect(host.textContent).toContain('Console Error');
    expect(host.textContent).toContain('Something went wrong');

    const button = host.querySelector('button');
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onRemoveError).toHaveBeenCalledWith('err-1');

    await cleanup();
  });

  it('auto-dismisses after the default duration', async () => {
    jest.useFakeTimers();

    const onRemoveError = jest.fn();
    const { cleanup } = await renderToast(
      <ErrorToastContainer
        errors={[{ id: 'err-2', message: 'Auto close' }]}
        onRemoveError={onRemoveError}
      />
    );

    await act(async () => {
      jest.advanceTimersByTime(5000);
    });

    expect(onRemoveError).toHaveBeenCalledWith('err-2');

    await cleanup();
    jest.useRealTimers();
  });
});