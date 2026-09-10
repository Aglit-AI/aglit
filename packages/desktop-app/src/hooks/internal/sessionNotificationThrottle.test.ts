import { scheduleSessionNotification } from './sessionNotificationThrottle';

describe('live session notifications', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('refreshes during a continuous stream instead of waiting for silence', () => {
    const timers = new Map<string, number>();
    let receivedEvents = 0;
    const renderedEventCounts: number[] = [];
    const notify = () => renderedEventCounts.push(receivedEvents);
    for (let index = 0; index < 10; index += 1) {
      receivedEvents += 1;
      scheduleSessionNotification(timers, 'chat', notify, 50);
      jest.advanceTimersByTime(20);
    }
    expect(renderedEventCounts).toEqual([3, 6, 9]);
    jest.advanceTimersByTime(50);
    expect(renderedEventCounts).toEqual([3, 6, 9, 10]);
    expect(timers.size).toBe(0);
  });

  it('keeps independent session deadlines and coalesces a burst', () => {
    const timers = new Map<string, number>();
    const first = jest.fn();
    const second = jest.fn();
    scheduleSessionNotification(timers, 'first', first, 50);
    jest.advanceTimersByTime(25);
    scheduleSessionNotification(timers, 'first', first, 50);
    scheduleSessionNotification(timers, 'second', second, 50);
    jest.advanceTimersByTime(25);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    jest.advanceTimersByTime(25);
    expect(second).toHaveBeenCalledTimes(1);
    expect(timers.size).toBe(0);
  });
});