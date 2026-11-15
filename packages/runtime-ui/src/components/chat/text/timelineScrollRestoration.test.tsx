import { createTimelineScrollRestoration } from './timelineScrollRestoration';

describe('task-card layout and retained scroll intent', () => {
  it('keeps following when a delayed task card grows before the follow frame', () => {
    const positions = createTimelineScrollRestoration();
    positions.save('chat', 500, 1000, 500, true);
    positions.save('chat', 500, 1240, 500, true);
    expect(positions.followsEnd('chat')).toBe(true);
    expect(positions.read('chat', 1400, 500)).toBe(900);
  });

  it('retains a reader position when a task card makes it temporarily near the end', () => {
    const positions = createTimelineScrollRestoration();
    positions.save('chat', 400, 920, 500, false);
    expect(positions.followsEnd('chat')).toBe(false);
    expect(positions.read('chat', 1400, 500)).toBe(400);
  });

  it('does not overwrite a visible snapshot with a minimized pane', () => {
    const positions = createTimelineScrollRestoration();
    positions.save('chat', 300, 1400, 500, false);
    positions.save('chat', 0, 1400, 0, true);
    expect(positions.read('chat', 1400, 500)).toBe(300);
  });
});
