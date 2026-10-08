import { useEffect, useState } from 'react';

import { fireEvent, render, screen } from '@testing-library/react';

import type { RemoteBootstrapStatus } from '../../stores/remoteBootstrapStore';
import { RemoteWorkspaceShellBoundary } from './RemoteWorkspaceShellBoundary';
import { RemoteEmployeeUnavailable } from './RemoteEmployeeUnavailable';

describe('employee bootstrap shell continuity', () => {
  it.each(['error', 'authenticated'] as const)(
    'allows switching and retrying an unreachable employee with status %s without mounting runtime content',
    status => {
      const select = jest.fn();
      const refresh = jest.fn();
      const retry = jest.fn();
      const view = (nextStatus: RemoteBootstrapStatus, authenticated = true) => (
        <RemoteWorkspaceShellBoundary
          status={nextStatus}
          remoteAuthenticated={authenticated}
          deviceUnavailable
          fallback="Sign in"
          unavailableFallback={
            <RemoteEmployeeUnavailable
              devices={[
                { deviceId: 'agle', deviceName: 'Agle', isHealthy: false },
                { deviceId: 'mike', deviceName: 'Mike', isHealthy: true },
              ]}
              selectedDeviceId="agle"
              onSelect={select}
              onRefresh={refresh}
              onRetry={retry}
            />
          }
        >
          <div>Private employee content</div>
        </RemoteWorkspaceShellBoundary>
      );
      const { rerender } = render(view(status));
      expect(screen.queryByText('Private employee content')).toBeNull();
      expect(screen.getByRole('heading')).toHaveTextContent('Agle is unavailable');
      fireEvent.click(screen.getByRole('button', { name: 'Retry connection' }));
      expect(retry).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Select computer' }));
      expect(refresh).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByText('Mike'));
      expect(select).toHaveBeenCalledWith('mike');
      for (const gatedStatus of ['needs_email', 'needs_2fa', 'error'] as const) {
        rerender(view(gatedStatus, false));
        expect(screen.queryByRole('navigation')).toBeNull();
        expect(screen.queryByText('Private employee content')).toBeNull();
        expect(screen.getByText('Sign in')).toBeInTheDocument();
      }
      rerender(view('needs_2fa'));
      expect(screen.queryByRole('navigation')).toBeNull();
    }
  );

  it('keeps the composer and selector mounted through employee switching and recovery', () => {
    const mounted = jest.fn();
    const unmounted = jest.fn();
    function Shell() {
      const [draft, setDraft] = useState('');
      useEffect(() => {
        mounted();
        return unmounted;
      }, []);
      return (
        <>
          <button>Select employee</button>
          <input
            aria-label="Message"
            value={draft}
            onChange={event => setDraft(event.target.value)}
          />
        </>
      );
    }
    const view = (status: RemoteBootstrapStatus, remoteAuthenticated = true) => (
      <RemoteWorkspaceShellBoundary
        status={status}
        remoteAuthenticated={remoteAuthenticated}
        fallback={<div>Loading Aglit</div>}
      >
        <Shell />
      </RemoteWorkspaceShellBoundary>
    );
    const { rerender } = render(view('authenticated'));
    const composer = screen.getByRole('textbox');
    const selector = screen.getByRole('button');
    fireEvent.change(composer, { target: { value: 'Keep this draft' } });
    for (const status of ['booting', 'booting', 'authenticated'] as const) {
      rerender(view(status));
      expect(screen.getByRole('textbox')).toBe(composer);
      expect(screen.getByRole('button')).toBe(selector);
      expect(composer).toHaveValue('Keep this draft');
      expect(screen.queryByText('Loading Aglit')).toBeNull();
    }
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(unmounted).not.toHaveBeenCalled();
    rerender(view('booting', false));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(unmounted).toHaveBeenCalledTimes(1);
  });

  it.each(['needs_email', 'needs_2fa', 'error'] as const)(
    'does not retain account UI when bootstrap reports %s',
    status => {
      const { rerender } = render(
        <RemoteWorkspaceShellBoundary status="authenticated" remoteAuthenticated fallback="Sign in">
          <input aria-label="Message" />
        </RemoteWorkspaceShellBoundary>
      );
      rerender(
        <RemoteWorkspaceShellBoundary status={status} remoteAuthenticated fallback="Sign in">
          <input aria-label="Message" />
        </RemoteWorkspaceShellBoundary>
      );
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.getByText('Sign in')).toBeInTheDocument();
    }
  );

  it('keeps first-time bootstrap behind the startup screen', () => {
    render(
      <RemoteWorkspaceShellBoundary
        status="booting"
        remoteAuthenticated={false}
        fallback="Loading Aglit"
      >
        <input aria-label="Message" />
      </RemoteWorkspaceShellBoundary>
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Loading Aglit')).toBeInTheDocument();
  });
});
