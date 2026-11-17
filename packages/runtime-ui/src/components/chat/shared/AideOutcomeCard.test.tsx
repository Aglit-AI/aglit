import { fireEvent, render, screen } from '@testing-library/react';
import { AideOutcomeCard, parseAideReviewReport } from './AideOutcomeCard';
import { TaskLifecycleCard } from './TaskLifecycleCard';

jest.mock('./TaskActivityCard', () => ({
  TaskActivityCard: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const report = {
  outcome: 'rework' as const, goalSha256: 'a'.repeat(64),
  feedback: 'Inspect the original readiness report and retained Pipeline records.',
  criterionPassed: false, disqualified: false, proofs: [],
};

test('renders reviewer outcome as a collapsed pill with expandable feedback', () => {
  render(<AideOutcomeCard report={report} employeeName="Agle (Staging)" />);
  const summary = screen.getByText('AIDE review · Rework requested').closest('summary')!;
  const details = summary.parentElement as HTMLDetailsElement;
  expect(details.open).toBe(false);
  expect(summary.textContent).toContain('Agle (Staging)');
  fireEvent.click(summary);
  expect(details.open).toBe(true);
  expect(screen.getByText(report.feedback)).toBeTruthy();
  expect(screen.getByText(/Reviewer report · Criterion not met/)).toBeTruthy();
});

test('only recognizes the bounded AIDE report contract, leaving ordinary JSON alone', () => {
  expect(parseAideReviewReport(JSON.stringify(report))).toEqual(report);
  for (const content of [JSON.stringify({ outcome: 'rework', feedback: 'hello' }),
    JSON.stringify({ ...report, goalSha256: 'invalid' }),
    JSON.stringify({ ...report, criterionPassed: 'yes' }),
    JSON.stringify({ ...report, proofs: [{}] }),
    JSON.stringify({ ...report, extra: true }), 'Not JSON', '{', null]) {
    expect(parseAideReviewReport(content)).toBeNull();
  }
});

test.each(['accepted', 'blocked'] as const)('presents %s as a reviewer report', outcome => {
  const { container } = render(<AideOutcomeCard report={{ ...report, outcome }} />);
  expect(container.querySelector('[data-aide-outcome]')?.getAttribute('data-aide-outcome')).toBe(outcome);
});

test('historical automatic completion uses employee name while explicit actors remain intact', () => {
  const metadata = { source: 'task_lifecycle', taskLifecycle: {
    action: 'completed', actorLabel: 'System', eventId: 'event',
  } };
  const { rerender } = render(<TaskLifecycleCard metadata={metadata} employeeName="Agle (Staging)" />);
  expect(screen.getByText('Agle (Staging) completed this task')).toBeTruthy();
  rerender(<TaskLifecycleCard metadata={{ ...metadata, taskLifecycle: { ...metadata.taskLifecycle, actorLabel: 'User' } }} employeeName="Agle" />);
  expect(screen.getByText('User completed this task')).toBeTruthy();
  rerender(<TaskLifecycleCard metadata={{ ...metadata, reportedTaskCompletion: true }} employeeName="Agle" />);
  expect(screen.getByText('System completed a task')).toBeTruthy();
});

test('automatic creation displays the employee who owned that part of the chat', () => {
  render(<TaskLifecycleCard metadata={{ source: 'task_lifecycle', taskLifecycle: {
    action: 'created', actorLabel: 'System', eventId: 'created',
  } }} employeeName="Agle" />);
  expect(screen.getByText('Agle created this task')).toBeTruthy();
});
