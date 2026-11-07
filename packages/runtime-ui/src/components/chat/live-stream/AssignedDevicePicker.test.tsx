import { fireEvent, render, screen } from '@testing-library/react';
import { AssignedDevicePicker } from './AssignedDevicePicker';

const devices = [
  { deviceId: 'laptop', displayName: 'MacBook Pro', kind: 'laptop', capabilities: ['screen_view'] },
  { deviceId: 'simulator', displayName: 'iPhone 17 simulator', kind: 'phone', availability: 'online', capabilities: ['screen_view'] },
  { deviceId: 'offline', displayName: 'Offline phone', kind: 'phone', availability: 'offline', capabilities: ['screen_view'] },
] as Parameters<typeof AssignedDevicePicker>[0]['devices'];
it('shows a one-device pill and keeps the editor focused while opening and selecting', () => {
  const select = jest.fn();
  render(<><input aria-label="Composer" /><AssignedDevicePicker devices={[devices[0]]}
    selectedId="laptop" onSelect={select}>Device MacBook Pro</AssignedDevicePicker></>);
  const input = screen.getByLabelText('Composer'); input.focus();
  const trigger = screen.getByRole('button', { name: 'Assigned device' });
  expect(fireEvent.mouseDown(trigger)).toBe(false);
  fireEvent.click(trigger, { detail: 1 });
  expect(document.activeElement).toBe(input);
  const option = screen.getByRole('option', { name: 'MacBook Pro' });
  expect(fireEvent.mouseDown(option)).toBe(false);
  fireEvent.click(option, { detail: 1 });
  expect(select).toHaveBeenCalledWith('laptop');
  expect(document.activeElement).toBe(input);
  expect(screen.queryByRole('listbox')).toBeNull();
});
it('supports keyboard navigation and prevents choosing offline devices', () => {
  const select = jest.fn();
  render(<AssignedDevicePicker devices={devices} selectedId="laptop" onSelect={select}>Device</AssignedDevicePicker>);
  const trigger = screen.getByRole('button', { name: 'Assigned device' }); trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByRole('option', { name: 'MacBook Pro' }));
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByRole('option', { name: 'iPhone 17 simulator' }));
  fireEvent.click(screen.getByRole('option', { name: 'Offline phone · Offline' }));
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(document.activeElement!);
  expect(select).toHaveBeenCalledWith('simulator');
  expect(document.activeElement).toBe(trigger);
});
