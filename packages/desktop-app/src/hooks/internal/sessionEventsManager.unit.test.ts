import {
  hasConnectionStateChanged,
  snapshotConnectionStateListeners,
} from './sessionConnectionStateDispatch';

describe('session connection state dispatch', () => {
  it('does not dispatch an unchanged state', () => {
    expect(hasConnectionStateChanged('connected', 'connected')).toBe(false);
    expect(hasConnectionStateChanged('connecting', 'connected')).toBe(true);
  });

  it('does not include listeners added during the current dispatch', () => {
    const replacementListener = jest.fn();
    const listeners = new Set<(sessionId: string, state: string) => void>();
    const firstListener = jest.fn(() => {
      listeners.delete(firstListener);
      listeners.add(replacementListener);
    });
    listeners.add(firstListener);

    const currentDispatch = snapshotConnectionStateListeners(listeners);
    currentDispatch.forEach(listener => listener('session-1', 'connected'));

    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(replacementListener).not.toHaveBeenCalled();

    const nextDispatch = snapshotConnectionStateListeners(listeners);
    nextDispatch.forEach(listener => listener('session-1', 'disconnected'));

    expect(replacementListener).toHaveBeenCalledTimes(1);
    expect(replacementListener).toHaveBeenCalledWith('session-1', 'disconnected');
  });
});
