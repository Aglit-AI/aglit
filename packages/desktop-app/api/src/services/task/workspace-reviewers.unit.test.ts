import {
  WorkspaceReviewers,
  reviewerAuthor,
  validateReviewerConfiguration,
} from './workspace-reviewers';

describe('workspace reviewers', () => {
  const song = { id: 'song', name: 'Song', instructions: '' };
  it('defaults to Song without persisting and isolates workspace selections', async () => {
    const records = new Map();
    const storage = {
      get: jest.fn(async (db, key) => records.get(`${db}:${key}`) ?? null),
      put: jest.fn(async (db, key, value) => {
        records.set(`${db}:${key}`, value);
      }),
    };
    const service = new WorkspaceReviewers(storage);
    expect(await service.get('one')).toEqual({
      workspaceId: 'one',
      reviewers: [song],
      defaultReviewerId: 'song',
    });
    expect(storage.put).not.toHaveBeenCalled();
    await service.save(
      'one',
      [song, { id: 'qa', name: ' Quality ', instructions: ' Check accessibility. ' }],
      'qa'
    );
    expect(await service.selected('one')).toEqual({
      id: 'qa',
      name: 'Quality',
      instructions: 'Check accessibility.',
      workspaceId: 'one',
    });
    expect(await service.selected('two')).toEqual({ ...song, workspaceId: 'two' });
    expect(reviewerAuthor(await service.selected('one')).displayName).toBe('Quality (Reviewer)');
    expect(reviewerAuthor({ ...song, workspaceId: 'one' }).id).not.toBe(
      reviewerAuthor({ ...song, workspaceId: 'two' }).id
    );
  });
  it('rejects empty, duplicate, malformed, or missing default profiles', () => {
    expect(() => validateReviewerConfiguration('', [song], 'song')).toThrow();
    expect(() => validateReviewerConfiguration('one', [], 'song')).toThrow();
    expect(() => validateReviewerConfiguration('one', [song, song], 'song')).toThrow();
    expect(() => validateReviewerConfiguration('one', [{ ...song, name: ' ' }], 'song')).toThrow();
    expect(() =>
      validateReviewerConfiguration('one', [{ ...song, instructions: 'x'.repeat(8001) }], 'song')
    ).toThrow();
    expect(() => validateReviewerConfiguration('one', [song], 'missing')).toThrow();
  });
});
