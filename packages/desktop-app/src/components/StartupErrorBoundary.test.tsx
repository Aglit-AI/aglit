import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { StartupErrorBoundary } from './StartupErrorBoundary';

it('keeps a reload action visible without exposing a failed chunk or scoped metadata', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const report = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const Fail = (): never => {
    throw new Error('Failed to fetch /devices/private-device/workspaces/private-workspace/chunk.js');
  };
  try {
    await act(async () => root.render(<StartupErrorBoundary><Fail /></StartupErrorBoundary>));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.querySelector('button')?.textContent).toBe('Reload');
    expect(host.textContent).not.toContain('private-device');
    expect(host.textContent).not.toContain('private-workspace');
    expect(host.textContent).not.toContain('chunk.js');
  } finally {
    await act(async () => root.unmount());
    report.mockRestore();
  }
});
