import {
  consumeTaskEmployeeVisitReset,
  resolveTaskEmployeeSelectionId,
  resolveTaskHeaderSelectedDeviceId,
  taskEmployeeVisitKey,
} from './taskEmployeeSelection';

const mike = { employeeId: 'mike', deviceId: '17c125cde5b5f413' };
const agle = { employeeId: 'agle', deviceId: '6274c588cc041450' };
const employees = [mike, agle];

describe('task employee first-load selection', () => {
  it('ignores leftover stored selection when opening Mike Tasks from chat', () => {
    expect(
      resolveTaskEmployeeSelectionId({
        storedSelection: { scopeKey: 'manager-scope', employeeId: agle.employeeId },
        scopeKey: 'manager-scope',
        routeDeviceId: mike.deviceId,
        owner: mike,
        employees,
        sourceEmployee: agle,
      })
    ).toBeNull();
  });

  it('keeps an explicit Tasks-page pick for the current collection scope', () => {
    expect(
      resolveTaskEmployeeSelectionId({
        storedSelection: { scopeKey: 'manager-scope', employeeId: agle.employeeId },
        scopeKey: 'manager-scope',
        routeDeviceId: mike.deviceId,
        owner: mike,
        employees,
        sourceEmployee: agle,
        userPicked: true,
      })
    ).toBe(agle.employeeId);
  });

  it('defaults Mike Tasks to the owner even when list self is Agle', () => {
    expect(
      resolveTaskEmployeeSelectionId({
        storedSelection: { scopeKey: 'other-scope', employeeId: agle.employeeId },
        scopeKey: 'manager-scope',
        routeDeviceId: mike.deviceId,
        owner: mike,
        employees,
        sourceEmployee: agle,
      })
    ).toBeNull();
  });

  it('selects the routed employee when that device is not the owner', () => {
    expect(
      resolveTaskEmployeeSelectionId({
        scopeKey: 'manager-scope',
        routeDeviceId: agle.deviceId,
        owner: mike,
        employees,
        sourceEmployee: agle,
      })
    ).toBe(agle.employeeId);
  });

  it('ignores a mismatched source employee when the route device is unknown', () => {
    expect(
      resolveTaskEmployeeSelectionId({
        scopeKey: 'manager-scope',
        routeDeviceId: mike.deviceId,
        owner: mike,
        employees: [mike],
        sourceEmployee: agle,
      })
    ).toBeNull();
  });
});

describe('task header selected device', () => {
  it('keeps the Mike route ahead of the first directory device', () => {
    expect(
      resolveTaskHeaderSelectedDeviceId({
        selectedEmployeeDeviceId: null,
        routeDeviceId: mike.deviceId,
        ownerDeviceId: mike.deviceId,
        collectionDeviceId: mike.deviceId,
        firstDeviceId: agle.deviceId,
        fallbackDeviceId: 'fallback',
      })
    ).toBe(mike.deviceId);
  });

  it('keeps an explicit employee selection ahead of the route', () => {
    expect(
      resolveTaskHeaderSelectedDeviceId({
        selectedEmployeeDeviceId: agle.deviceId,
        routeDeviceId: mike.deviceId,
        ownerDeviceId: mike.deviceId,
        collectionDeviceId: mike.deviceId,
        firstDeviceId: mike.deviceId,
        fallbackDeviceId: 'fallback',
      })
    ).toBe(agle.deviceId);
  });
});

describe('task employee visit reset', () => {
  it('clears a prior Tasks pick when returning from chat on the same route', () => {
    const chatVisit = taskEmployeeVisitKey('new-chat', mike.deviceId);
    const tasksVisit = taskEmployeeVisitKey('tasks', mike.deviceId);
    expect(
      consumeTaskEmployeeVisitReset({
        visitKey: tasksVisit,
        previousVisitKey: chatVisit,
        userPicked: true,
      })
    ).toEqual({ visitKey: tasksVisit, userPicked: false });
  });

  it('keeps an in-page pick while the Tasks visit is unchanged', () => {
    const tasksVisit = taskEmployeeVisitKey('tasks', mike.deviceId);
    expect(
      consumeTaskEmployeeVisitReset({
        visitKey: tasksVisit,
        previousVisitKey: tasksVisit,
        userPicked: true,
      })
    ).toEqual({ visitKey: tasksVisit, userPicked: true });
  });
});
