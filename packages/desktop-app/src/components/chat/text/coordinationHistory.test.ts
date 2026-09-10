import { isLegacyEmployeeProjection } from './coordinationHistory';

it('hides old employee reports and copied session entries after reload', () => {
  expect(isLegacyEmployeeProjection({ metadata: { source: 'employee_task_report' } })).toBe(true);
  expect(isLegacyEmployeeProjection({ metadata: { sharedChatSource: { sessionId: 'employee-chat' } } })).toBe(true);
});
it('preserves the actual manager opening request and employee replies in their own chat', () => {
  expect(isLegacyEmployeeProjection({ metadata: { author: { kind: 'agent', displayName: 'Mike' } } })).toBe(false);
  expect(isLegacyEmployeeProjection({ metadata: { fromRespondToUserTool: true } })).toBe(false);
});
