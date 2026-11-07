import { render, screen } from '@testing-library/react';
import { AssignedStreamDeviceSelector } from './AssignedStreamDeviceSelector';

const current = { deviceId: 'iphone', displayName: 'iPhone 17', kind: 'phone' as const,
  platform: 'ios' as const, capabilities: ['screen_view' as const] };
it('keeps the known current device visible when inventory fails without offering stale choices', () => {
  const select = jest.fn();
  render(<AssignedStreamDeviceSelector devices={[current, { ...current, deviceId: 'other', displayName: 'Other phone' }]}
    selectedId="iphone" currentDevice={current} error="Assigned devices are unavailable" onSelect={select} />);
  expect(screen.getByText('iPhone 17')).toBeDefined();
  expect((screen.getByRole('button', { name: 'Assigned device' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText('Other phone')).toBeNull();
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('Showing the current device');
  expect(select).not.toHaveBeenCalled();
});
it('shows exact current-stream metadata while inventory is empty or loading', () => {
  render(<AssignedStreamDeviceSelector devices={[]} selectedId="iphone"
    currentDevice={current} error={null} onSelect={() => { throw Error('Must not change the stream'); }} />);
  expect(screen.getByText('iPhone 17')).toBeDefined();
});
it('always offers the selector for one admitted screen', () => {
  render(<AssignedStreamDeviceSelector devices={[current]} selectedId="iphone" error={null} onSelect={() => {}} />);
  expect((screen.getByRole('button', { name: 'Assigned device' }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByText('iPhone 17')).toBeDefined();
});
