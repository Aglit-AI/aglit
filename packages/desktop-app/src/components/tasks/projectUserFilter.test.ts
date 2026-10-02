import { projectMatchesUser } from './projectUserFilter';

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
