import { projectMatchesUser, taskMatchesCreator } from './projectUserFilter';

it('defaults to the authenticated requester and hides unknown ownership', () => {
  expect(projectMatchesUser({ requestedByEmail: 'Mike@Example.com' }, ' mike@example.com ')).toBe(
    true
  );
  expect(projectMatchesUser({ requestedByEmail: 'someone@example.com' }, 'mike@example.com')).toBe(
    false
  );
  expect(projectMatchesUser({}, 'mike@example.com')).toBe(false);
  expect(projectMatchesUser({ requestedByEmail: 'mike@example.com' }, '')).toBe(false);
});

it('matches the authenticated task creator without using employee assignment or parent Project', () => {
  const assignedToMe = { requestedByEmail: 'other@example.com', employeeEmail: 'me@example.com' };
  const createdByMe = { requestedByEmail: ' ME@example.com ', employeeEmail: 'other@example.com' };
  expect(taskMatchesCreator(assignedToMe, 'me@example.com')).toBe(false);
  expect(taskMatchesCreator(createdByMe, 'me@example.com')).toBe(true);
  expect(taskMatchesCreator({}, 'me@example.com')).toBe(false);
  expect(taskMatchesCreator(createdByMe, '')).toBe(false);
});
