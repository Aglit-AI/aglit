import { readPersistedTaskPresentationMetadata } from './persistedTaskTitle';

describe('persisted Task Project presentation', () => {
  it('reads a Project’s own identity and persisted color', () => {
    expect(
      readPersistedTaskPresentationMetadata({
        id: 'project',
        kind: 'project',
        name: 'Sprint',
        projectColor: '#10b981',
      }).project
    ).toEqual({ id: 'project', name: 'Sprint', color: '#10b981', isSelf: true });
  });
  it('uses the authorized ancestor Project rather than an ordinary parent', () => {
    expect(
      readPersistedTaskPresentationMetadata({
        id: 'task',
        kind: 'task',
        parentTaskId: 'ordinary-parent',
        projectReference: {
          status: 'project',
          projectId: 'canonical-project',
          projectName: 'Sprint',
          projectColor: '#f59e0b',
        },
      }).project
    ).toEqual({ id: 'canonical-project', name: 'Sprint', color: '#f59e0b', isSelf: false });
  });
  it.each([
    undefined,
    { status: 'none' },
    { status: 'unavailable', projectId: 'denied', projectName: 'Private' },
    { status: 'project', projectName: 'Incomplete' },
  ])('does not infer a Project or expose unavailable metadata: %p', projectReference => {
    expect(
      readPersistedTaskPresentationMetadata({ parentTaskId: 'ordinary-parent', projectReference })
        .project
    ).toBeUndefined();
  });
});
