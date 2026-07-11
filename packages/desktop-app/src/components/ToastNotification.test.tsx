import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';

import { describe, expect, it, jest } from '@jest/globals';

import { ToastContainer } from './ToastNotification';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: () => 'Close notification',
  }),
}));

jest.mock('lucide-react', () => ({
  AlertCircle: ({ className }: { className?: string }) => (
    <svg className={className} data-testid="alert-circle" />
  ),
  CheckCircle: ({ className }: { className?: string }) => (
    <svg className={className} data-testid="check-circle" />
  ),
  Info: ({ className }: { className?: string }) => <svg className={className} data-testid="info" />,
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

describe('ToastContainer', () => {
  it('renders nothing when there are no toasts', async () => {
    const { host, cleanup } = await renderToast(
      <ToastContainer toasts={[]} onRemoveToast={jest.fn()} />
    );

    expect(host.innerHTML).toBe('');

    await cleanup();
  });

  it('renders a monochrome toast and allows manual dismiss', async () => {
    jest.useFakeTimers();
    const onRemoveToast = jest.fn();
    const { cleanup } = await renderToast(
      <ToastContainer
        toasts={[{ id: 'toast-1', message: 'Task created', type: 'success', duration: 10_000 }]}
        onRemoveToast={onRemoveToast}
      />
    );

    const toast = document.body.querySelector('[data-aglit-toast="true"]') as HTMLElement | null;
    expect(toast).not.toBeNull();
    expect(toast?.textContent).toContain('Task created');
    expect(toast?.className).toContain('bg-black');
    expect(toast?.className).toContain('border-white/30');

    const button = document.body.querySelector('button');
    flushSync(() => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    jest.advanceTimersByTime(300);

    expect(onRemoveToast).toHaveBeenCalledWith('toast-1');

    await cleanup();
    jest.useRealTimers();
  });
});
