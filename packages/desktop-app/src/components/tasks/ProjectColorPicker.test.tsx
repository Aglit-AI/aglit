import { act, fireEvent, render, screen } from '@testing-library/react';

import { ProjectColorPicker } from './ProjectColorPicker';

describe('ProjectColorPicker', () => {
  it('rejects incomplete hex input and saves a corrected keyboard-entered color', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const { container } = render(
      <ProjectColorPicker
        projectId="project-id"
        projectName="Sprint"
        color="#6366f1"
        onSave={onSave}
      />
    );
    const hex = screen.getByRole('textbox', { name: 'Project color hex' });
    fireEvent.change(hex, { target: { value: '#12' } });
    expect(hex.getAttribute('aria-invalid')).toBe('true');
    expect((screen.getByText('Save color') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(container.querySelector('form')!);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(hex, { target: { value: '#10B981' } });
    expect(hex.getAttribute('aria-invalid')).toBe('false');
    expect((screen.getByLabelText('Project color') as HTMLInputElement).value).toBe('#10b981');
    await act(async () => fireEvent.click(screen.getByText('Save color')));
    expect(onSave).toHaveBeenCalledWith('project-id', '#10b981');
  });

  it('treats uppercase persisted color as unchanged', () => {
    render(
      <ProjectColorPicker
        projectId="project-id"
        projectName="Sprint"
        color="#AABBCC"
        onSave={jest.fn()}
      />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Project color hex' }), {
      target: { value: '#AABBCC' },
    });
    expect((screen.getByText('Save color') as HTMLButtonElement).disabled).toBe(true);
  });

  it('saves the selected color to the canonical Project and waits for persisted color', async () => {
    let finish!: () => void;
    const onSave = jest.fn(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    const { container, rerender } = render(
      <ProjectColorPicker
        projectId="project-id"
        projectName="Sprint"
        color="#6366f1"
        onSave={onSave}
      />
    );
    fireEvent.change(screen.getByLabelText('Project color'), { target: { value: '#10b981' } });
    fireEvent.click(screen.getByText('Save color'));
    expect(onSave).toHaveBeenCalledWith('project-id', '#10b981');
    expect((screen.getByText('Saving…') as HTMLButtonElement).disabled).toBe(true);
    expect(container.querySelector('svg')?.style.color).toBe('rgb(99, 102, 241)');
    await act(async () => finish());
    rerender(
      <ProjectColorPicker
        projectId="project-id"
        projectName="Sprint"
        color="#10b981"
        onSave={onSave}
      />
    );
    expect(container.querySelector('svg')?.style.color).toBe('rgb(16, 185, 129)');
    expect((screen.getByText('Save color') as HTMLButtonElement).disabled).toBe(true);
  });

  it('retains the persisted color on failure and permits retry', async () => {
    const onSave = jest.fn().mockRejectedValue(new Error('Access unavailable'));
    const { container } = render(
      <ProjectColorPicker
        projectId="project-id"
        projectName="Sprint"
        color="#6366f1"
        onSave={onSave}
      />
    );
    fireEvent.change(screen.getByLabelText('Project color'), { target: { value: '#f59e0b' } });
    await act(async () => fireEvent.click(screen.getByText('Save color')));
    expect(screen.getByRole('alert').textContent).toBe('Access unavailable');
    expect(container.querySelector('svg')?.style.color).toBe('rgb(99, 102, 241)');
    expect((screen.getByText('Save color') as HTMLButtonElement).disabled).toBe(false);
  });

  it('resets unsaved changes when the selected Project changes', () => {
    const onSave = jest.fn();
    const { rerender } = render(
      <ProjectColorPicker projectId="first" projectName="First" color="#6366f1" onSave={onSave} />
    );
    fireEvent.change(screen.getByLabelText('Project color'), { target: { value: '#10b981' } });
    rerender(
      <ProjectColorPicker projectId="second" projectName="Second" color="#f59e0b" onSave={onSave} />
    );
    expect((screen.getByLabelText('Project color') as HTMLInputElement).value).toBe('#f59e0b');
    expect(onSave).not.toHaveBeenCalled();
  });
});
