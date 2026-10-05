import { createTimelineScrollRestoration } from './timelineScrollRestoration';

describe('timeline viewport across remounts', () => {
  it('leaves a new conversation on its normal initial-scroll path', () => {
    const state = createTimelineScrollRestoration();
    expect(state.read('new', 471, 237)).toBeNull();
    expect(state.followsEnd('new')).toBe(true);
  });
  it('retains the reader position when history grows while the pane is closed', () => {
    const state = createTimelineScrollRestoration();
    state.save('chat', 82.22, 471, 237);
    expect(state.read('chat', 650, 237)).toBe(82.22);
    expect(state.read('other', 650, 237)).toBeNull();
    expect(state.followsEnd('chat')).toBe(false);
  });
  it('follows the current end only when the reader was already at the end', () => {
    const state = createTimelineScrollRestoration();
    state.save('chat', 234, 471, 237);
    expect(state.read('chat', 650, 237)).toBe(413);
    expect(state.followsEnd('chat')).toBe(true);
  });
  it('clamps a retained position to a smaller restored viewport range', () => {
    const state = createTimelineScrollRestoration();
    state.save('chat', 82, 471, 237);
    expect(state.read('chat', 260, 237)).toBe(23);
  });
  it('retains following when a near-bottom pane is reopened after new tool results', () => {
    const state = createTimelineScrollRestoration();
    state.save('chat', 194, 471, 237);
    expect(state.followsEnd('chat')).toBe(true);
    expect(state.read('chat', 650, 237)).toBe(413);
  });
  it('does not overwrite the position during hidden or invalid layout cleanup', () => {
    const state = createTimelineScrollRestoration();
    state.save('chat', 82, 471, 237);
    state.save('chat', 0, 0, 0);
    state.save('chat', NaN, 471, 237);
    expect(state.read('chat', 471, 237)).toBe(82);
  });
  it('bounds retained sessions while keeping the latest saved session', () => {
    const state = createTimelineScrollRestoration(2);
    state.save('a', 10, 500, 100);
    state.save('b', 20, 500, 100);
    state.save('a', 30, 500, 100);
    state.save('c', 40, 500, 100);
    expect(state.read('b', 500, 100)).toBeNull();
    expect(state.read('a', 500, 100)).toBe(30);
    expect(state.read('c', 500, 100)).toBe(40);
  });
});
