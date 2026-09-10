import type { EmployeeTaskCard, ToolExecutionRecord } from '@aglit-ai/types';
import { render, screen } from '@testing-library/react';

import {
  EmployeeTaskReceiptCards,
  PersistentEmployeeTaskCards,
  groupEmployeeReceiptsByTimelinePosition,
} from './PersistentEmployeeTaskCards';

const card: EmployeeTaskCard = {
  handoff: {
    employee_id: 'employee-miki',
    employee_name: 'Miki',
    task_id: 'task-one',
    task_name: 'Keep employee identity visible',
    admission_status: 'queued',
    start_criteria: 'Awaiting provider attachment',
  },
  createdAt: '2026-09-09T00:00:00Z',
  updatedAt: '2026-09-09T00:01:00Z',
};
const creation = {
  id: 'creation',
  toolName: 'p1_task',
  arguments: { action: 'create', employee_id: 'employee-miki' },
  result: { _meta: { employeeTask: { handoff: card.handoff, updatedAt: card.updatedAt } } },
} as ToolExecutionRecord;

it('places each creation in chronological history, independently of later status updates', () => {
  const items = [new Date('2026-09-08T23:59:00Z'), new Date('2026-09-09T00:02:00Z')].map(timestamp => ({ timestamp }));
  const positions = groupEmployeeReceiptsByTimelinePosition([card], items);
  expect(positions.get(0)).toBeUndefined();
  expect(positions.get(1)).toEqual([card]);
  expect(groupEmployeeReceiptsByTimelinePosition([{ ...card, updatedAt: '2026-09-10T00:00:00Z' }], items).has(1)).toBe(true);
  expect(groupEmployeeReceiptsByTimelinePosition([card], []).get(0)).toEqual([card]);
});

it('shows the durable card before old tool pages arrive and does not duplicate it afterward', () => {
  const surface = (tools: ToolExecutionRecord[]) => (
    <>
      <EmployeeTaskReceiptCards cards={[card]} />
      <PersistentEmployeeTaskCards tools={tools} sessionTools={tools} projectedCards={[card]} />
    </>
  );
  const { rerender, container } = render(surface([]));
  expect(screen.getByText('Miki')).toBeVisible();
  expect(screen.getByText('Keep employee identity visible')).toBeVisible();
  expect(screen.queryByText('Queued')).not.toBeInTheDocument();
  rerender(surface([creation, { ...creation, id: 'unbound', result: undefined }]));
  expect(container.querySelectorAll('[data-employee-task-handoff]')).toHaveLength(1);
  expect(container.querySelector('time')).toBeNull();
  expect(screen.queryByText(/^Created /)).not.toBeInTheDocument();
});

it('updates the same task from queued to running without changing creation time', () => {
  const { rerender, container } = render(<EmployeeTaskReceiptCards cards={[card]} />);
  const element = container.querySelector('[data-employee-task-handoff]');
  rerender(
    <EmployeeTaskReceiptCards
      cards={[
        {
          ...card,
          updatedAt: '2026-09-09T00:10:00Z',
          handoff: { ...card.handoff, admission_status: 'running' },
        },
      ]}
    />
  );
  expect(screen.queryByText('Running')).not.toBeInTheDocument();
  expect(screen.queryByText('Queued')).not.toBeInTheDocument();
  expect(container.querySelector('[data-employee-task-handoff]')).toBe(element);
  expect(container.querySelector('time')).toBeNull();
  expect(screen.queryByText(/^Created /)).not.toBeInTheDocument();
});

it('shows a fresh confirmed task while its backend projection is in flight', () => {
  render(
    <PersistentEmployeeTaskCards tools={[creation]} sessionTools={[creation]} projectedCards={[]} />
  );
  expect(screen.getByText('Miki')).toBeVisible();
});
