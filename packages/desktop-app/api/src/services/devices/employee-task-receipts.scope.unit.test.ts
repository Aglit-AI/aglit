import { container } from 'tsyringe';
import { resolveEmployeeTaskReceiptId } from './employee-task-receipts';

jest.mock('tsyringe', () => ({ container: { resolve: jest.fn() } }));
jest.mock('../task/task-service', () => ({ TaskService: class {} }), { virtual: true });
jest.mock('node:fs', () => ({
  promises: { readdir: jest.fn().mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' })) },
}));

describe('local diagnostic authorization', () => {
  const getTaskForExecution = jest.fn();
  const localTask = (workspaceId = 'caller-workspace', agentId = 'caller-agent') => ({
    id: 'local-task', ticketId: 'AGLI-2643', workspaceId,
    sequence: { tool: { config: { agentId } } },
  });
  const read = (workspaceId: string | undefined = 'caller-workspace') =>
    resolveEmployeeTaskReceiptId({ userDataPath: '/synthetic-fixture' } as any,
      'caller-agent', 'AGLI-2643', 'employee', workspaceId);

  beforeEach(() => {
    jest.clearAllMocks();
    (container.resolve as jest.Mock).mockReturnValue({ getTaskForExecution });
  });

  it('discloses the precise local blocker only to its authorized workspace and owner', async () => {
    getTaskForExecution.mockResolvedValue(localTask());
    await expect(read()).rejects.toThrow('No manager outbound delegation receipt matches this exact task');
    expect(getTaskForExecution).toHaveBeenCalledWith('AGLI-2643', 'caller-workspace');
  });

  it.each([
    ['foreign workspace', localTask('foreign-workspace'), 'caller-workspace'],
    ['foreign agent', localTask('caller-workspace', 'foreign-agent'), 'caller-workspace'],
    ['missing authenticated workspace', localTask(), ''],
  ])('does not reveal a resolved record in a %s', async (_label, task, workspace) => {
    getTaskForExecution.mockResolvedValue(null);
    const missingError = await read(workspace as string).catch(error => error.message);
    expect(missingError).toMatch(/^Invalid employee task reference:/);
    getTaskForExecution.mockResolvedValue(task);
    await expect(read(workspace as string)).rejects.toThrow(missingError);
  });
});
