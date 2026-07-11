import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';

import { describe, expect, it, jest } from '@jest/globals';

import { ErrorToastContainer } from './ErrorToast';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: () => 'Console Error',
  }),
}));

jest.mock('lucide-react', () => ({
  AlertTriangle: ({ className }: { className?: string }) => (
    <svg className={className} data-testid="alert-triangle" />
  ),
  X: ({ className }: { className?: string }) => <svg className={className} data-testid="close" />,
}));

const renderToast = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  flushSync(() => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      flushSync(() => {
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
    expect(host.querySelector('[data-aglit-toast="true"]')?.className).toContain('bg-black');
    expect(host.querySelector('[data-aglit-toast="true"]')?.className).toContain(
      'border-white/30'
    );

    const button = host.querySelector('button');
    flushSync(() => {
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

    jest.advanceTimersByTime(5000);

    expect(onRemoveError).toHaveBeenCalledWith('err-2');

    await cleanup();
    jest.useRealTimers();
  });
});
