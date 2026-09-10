import type { useTasksSurfaceStore as TasksStore } from './tasksSurfaceStore';

const storageKey = 'aglit:tasks:employee-selection:v1';
const scopeKey = JSON.stringify(['manager-device', 'workspace', 'manager-agent']);
const reloadStore = (): typeof TasksStore => {
  jest.resetModules();
  return require('./tasksSurfaceStore').useTasksSurfaceStore;
};

describe('Tasks employee selection persistence', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('restores the chosen employee after a full reload', () => {
    reloadStore().getState().setEmployeeSelection({ scopeKey, employeeId: 'mike' });
    expect(reloadStore().getState().employeeSelection).toEqual({ scopeKey, employeeId: 'mike' });
  });

  it('preserves an explicit manager-wide selection after reload', () => {
    reloadStore().getState().setEmployeeSelection({ scopeKey, employeeId: null });
    expect(reloadStore().getState().employeeSelection).toEqual({ scopeKey, employeeId: null });
  });

  it('keeps canonical collection scope across employee chat navigation', () => {
    const store = reloadStore();
    store.getState().setEmployeeSelection({ scopeKey, employeeId: 'mike' });
    window.history.replaceState({}, '', '/devices/employee-device/workspaces/workspace/chats/chat');
    store.getState().hydrateFromLocation();
    expect(store.getState().employeeSelection).toEqual({ scopeKey, employeeId: 'mike' });
    expect(reloadStore().getState().employeeSelection).toEqual({ scopeKey, employeeId: 'mike' });
  });

  it.each([
    'invalid JSON',
    'null',
    '{}',
    '[]',
    '{"scopeKey":5,"employeeId":"mike"}',
    '{"scopeKey":"scope","employeeId":42}',
    '{"scopeKey":"scope","employeeId":""}',
    '{"scopeKey":"","employeeId":null}',
  ])('ignores malformed stored selection: %s', value => {
    window.sessionStorage.setItem(storageKey, value);
    expect(reloadStore().getState().employeeSelection).toBeNull();
  });

  it('continues using memory when storage writes are unavailable', () => {
    const store = reloadStore();
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() =>
      store.getState().setEmployeeSelection({ scopeKey, employeeId: 'mike' })
    ).not.toThrow();
    expect(store.getState().employeeSelection).toEqual({ scopeKey, employeeId: 'mike' });
  });

  it('starts without a saved preference when storage reads are unavailable', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(reloadStore().getState().employeeSelection).toBeNull();
  });
});
