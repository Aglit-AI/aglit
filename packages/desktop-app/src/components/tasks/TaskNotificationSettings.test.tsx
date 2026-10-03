import { fireEvent, render, screen } from '@testing-library/react';

import { TaskNotificationSettings } from './TaskNotificationSettings';

const callbacks = () => ({ onOpen: jest.fn(), onRetry: jest.fn(), onChange: jest.fn() });

describe('TaskNotificationSettings', () => {
  it('loads on opening and never presents guessed checked states', () => {
    const handlers = callbacks();
    render(
      <TaskNotificationSettings {...handlers} settings={null} loading saving={false} error={null} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Task notification settings' }));
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toContain('Loading');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('requests a change and displays only the authoritative checked value', () => {
    const handlers = callbacks();
    const settings = [{ id: 'setting', label: 'Enable notifications from ICs', enabled: true }];
    const { rerender } = render(
      <TaskNotificationSettings
        {...handlers}
        settings={settings}
        loading={false}
        saving={false}
        error={null}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Task notification settings' }));
    fireEvent.click(screen.getByRole('checkbox'));
    expect(handlers.onChange).toHaveBeenCalledWith('setting', false);
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    rerender(
      <TaskNotificationSettings
        {...handlers}
        settings={[{ ...settings[0], enabled: false }]}
        loading={false}
        saving={false}
        error={null}
      />
    );
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  });

  it('disables changes during persistence and retains the last state on failure with retry', () => {
    const handlers = callbacks();
    const settings = [
      { id: 'setting', label: 'Enable task creation notifications', enabled: true },
    ];
    const { rerender } = render(
      <TaskNotificationSettings
        {...handlers}
        settings={settings}
        loading={false}
        saving
        error={null}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Task notification settings' }));
    expect(screen.getByRole('checkbox').closest('fieldset')?.disabled).toBe(true);
    rerender(
      <TaskNotificationSettings
        {...handlers}
        settings={settings}
        loading={false}
        saving={false}
        error="Could not save notification settings."
      />
    );
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('Could not save');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(handlers.onRetry).toHaveBeenCalledTimes(1);
  });
});
