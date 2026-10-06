import { fireEvent, render, screen } from '@testing-library/react';

import { TaskProjectHeading } from './TaskProjectHeading';

describe('TaskProjectHeading', () => {
  it('opens without activating its enclosing row and contains keyboard events', () => {
    const open = jest.fn();
    const row = jest.fn();
    render(
      <div onClick={row} onKeyDown={row}>
        <TaskProjectHeading name="Project" color="#6366f1" count={2} onOpen={open} />
      </div>
    );
    const heading = screen.getByRole('button', { name: 'Open Project chat: Project' });
    fireEvent.click(heading);
    heading.focus();
    fireEvent.keyDown(heading, { key: 'Enter' });
    fireEvent.keyDown(heading, { key: ' ' });
    expect(document.activeElement).toBe(heading);
    expect(open).toHaveBeenCalledTimes(1);
    expect(row).not.toHaveBeenCalled();
  });

  it('renders an inert heading without an authorized destination', () => {
    render(<TaskProjectHeading name="Project unavailable" color="#9ca3af" count={1} />);
    expect(screen.getByRole('heading', { name: 'Project unavailable' })).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
