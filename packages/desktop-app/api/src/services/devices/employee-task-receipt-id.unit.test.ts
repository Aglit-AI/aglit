import { employeeTaskIdFromResolvedTask } from './employee-task-dispatch';

describe('employeeTaskIdFromResolvedTask', () => {
  const receipt = `et-${'a'.repeat(40)}`;

  it('keeps an explicit et- receipt id', () => {
    expect(employeeTaskIdFromResolvedTask(receipt, { id: 'uuid' })).toBe(receipt);
  });

  it('uses delegatedExecution.taskId for AGLI tickets and manager UUIDs', () => {
    expect(
      employeeTaskIdFromResolvedTask('AGLI-100', {
        id: 'd25df3fe-7e4a-4026-a01a-ded085dc0b97',
        ticketId: 'AGLI-100',
        delegatedExecution: { taskId: receipt },
      })
    ).toBe(receipt);
  });

  it('uses the task id when the canonical record is already the et- receipt', () => {
    expect(employeeTaskIdFromResolvedTask('AGLI-100', { id: receipt, ticketId: 'AGLI-100' })).toBe(
      receipt
    );
  });

  it('returns null when the task is local and has no employee receipt', () => {
    expect(
      employeeTaskIdFromResolvedTask('AGLI-35', {
        id: 'd25df3fe-7e4a-4026-a01a-ded085dc0b97',
        ticketId: 'AGLI-35',
      })
    ).toBeNull();
  });
});
