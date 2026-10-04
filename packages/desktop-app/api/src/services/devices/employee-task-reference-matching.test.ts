import {
  findRecentDuplicateCreation,
  hasUnambiguousEmployeeTaskMatch,
  rankEmployeeTaskReferences,
  type EmployeeTaskReferenceShape,
} from './employee-task-reference-matching';

const reference = (
  taskId: string,
  name: string,
  employeeId = 'employee',
  status = 'active'
): EmployeeTaskReferenceShape => ({
  delegation: {
    employeeId,
    workspaceId: 'workspace',
    originSessionId: 'manager-session',
    employeeTaskId: taskId,
    requestId: 'request-1',
  },
  handoff: {
    task_name: name,
  },
  lastKnownStatus: { status },
  updatedAt: '2026-09-21T00:00:00.000Z',
});

describe('employee task reference matching', () => {
  it('resolves one matching unfinished direct-report task without requiring its id', () => {
    const match = reference(`et-${'a'.repeat(40)}`, 'Diagnose AGLI-2426 missing assets');
    const unrelated = reference(`et-${'b'.repeat(40)}`, 'Fix terminal previews');

    expect(
      rankEmployeeTaskReferences(
        [unrelated, match],
        'Diagnose AGLI-2426 missing image assets',
        'employee'
      )
    ).toMatchObject([{ taskId: match.delegation.employeeTaskId, score: expect.any(Number) }]);
  });

  it('excludes completed tasks and tasks owned by another employee', () => {
    expect(
      rankEmployeeTaskReferences(
        [
          reference(`et-${'a'.repeat(40)}`, 'Diagnose missing assets', 'employee', 'completed'),
          reference(`et-${'b'.repeat(40)}`, 'Diagnose missing assets', 'other'),
        ],
        'Diagnose missing assets',
        'employee'
      )
    ).toEqual([]);
  });

  it('treats an exact objective as definitive despite similarly named older drafts', () => {
    const exact = reference(`et-${'a'.repeat(40)}`, 'Confirm delegation delivery 6099');
    const similar = reference(`et-${'b'.repeat(40)}`, 'Confirm delegation delivery');
    const candidates = rankEmployeeTaskReferences(
      [similar, exact],
      'Confirm delegation delivery 6099',
      'employee'
    );

    expect(candidates.map(candidate => candidate.score)).toEqual([1, 6 / 7]);
    expect(hasUnambiguousEmployeeTaskMatch(candidates)).toBe(true);
  });

  it('does not choose the newer release session when two tasks have the same objective', () => {
    const login = reference(`et-${'c'.repeat(40)}`, 'Inspect corporate browser sign-in');
    const release = {
      ...reference(`et-${'d'.repeat(40)}`, 'Inspect corporate browser sign-in'),
      updatedAt: '2026-09-21T01:00:00.000Z',
    };
    const candidates = rankEmployeeTaskReferences(
      [login, release], 'Inspect corporate browser sign-in', 'employee'
    );
    expect(candidates.map(candidate => candidate.taskId)).toEqual([
      release.delegation.employeeTaskId, login.delegation.employeeTaskId,
    ]);
    expect(hasUnambiguousEmployeeTaskMatch(candidates)).toBe(false);
  });

  it.each([{ sessionId: 'login-session' }, { runId: 'login-run' }])(
    'does not discard exact session/run hints in an objective-only lookup: %p', scope => {
      const release = reference(`et-${'d'.repeat(40)}`, 'Inspect corporate browser sign-in');
      expect(() => rankEmployeeTaskReferences(
        [release], 'Inspect corporate browser sign-in', 'employee', scope
      )).toThrow('An exact delegated task identifier is required');
    }
  );

  it('reuses a near-identical create retry from the same manager session', () => {
    const existing = {
      ...reference(`et-${'a'.repeat(40)}`, 'Diagnose AGLI-2426 missing assets'),
      updatedAt: '2026-09-21T04:49:31.000Z',
    };

    expect(
      findRecentDuplicateCreation([existing], {
        employeeId: 'employee',
        workspaceId: 'workspace',
        originSessionId: 'manager-session',
        requestId: 'request-1',
        name: 'Diagnose missing image assets',
        now: Date.parse('2026-09-21T04:50:14.000Z'),
      })
    ).toBe(existing);
  });

  it('does not let an abandoned draft from another execution block a new delegation', () => {
    const abandoned = {
      ...reference(`et-${'a'.repeat(40)}`, 'Confirm delegation delivery'),
      updatedAt: '2026-09-21T04:49:31.000Z',
    };

    expect(
      findRecentDuplicateCreation([abandoned], {
        employeeId: 'employee',
        workspaceId: 'workspace',
        originSessionId: 'manager-session',
        requestId: 'request-2',
        name: 'Confirm delegation delivery',
        now: Date.parse('2026-09-21T04:50:14.000Z'),
      })
    ).toBeNull();
  });
});
