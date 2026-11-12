import { fireEvent, render, screen } from '@testing-library/react';
import { DevSwarmReview } from './DevSwarmReview';
import { p1_systemTools } from '../../../generated/tool-client';
import { openExpandableMediaDialog } from '../../shared/ExpandableSecureMedia';

jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../../../generated/tool-client', () => ({ p1_systemTools: { system: jest.fn() } }));
jest.mock('../../shared/ExpandableSecureMedia', () => ({ openExpandableMediaDialog: jest.fn() }));

const first = 'a'.repeat(40);
const second = 'b'.repeat(40);
const attachment = 'https://github.com/user-attachments/assets/example';
const patch = '@@ -1 +1 @@\n-before\n+after';
const commits = [
  { sha: first, title: 'Newest', date: '2026-11-10', proofs: [{ title: 'Verified behavior', url: attachment, kind: 'image' as const }] },
  { sha: second, title: 'Earlier', date: '2026-11-09', proofs: [] },
];

it('reviews the full PR, opens a commit’s inline proof, and switches to its own patch', async () => {
  jest.mocked(p1_systemTools.system).mockImplementation(async input => ({
    success: true,
    data: {
      action: 'review_dev_swarm', success: true, projects: [],
      swarm_review: {
        number: 42, url: 'https://github.com/org/repo/pull/42', head: first,
        commits,
        files: 'commit_sha' in input && input.commit_sha
          ? [{ path: 'one.ts', additions: 1, deletions: 1, patch }]
          : [{ path: 'all.ts', additions: 1, deletions: 1, patch }],
      },
    },
  }));
  render(<DevSwarmReview employeeId="employee" path="/repo" onClose={jest.fn()} onUnavailable={jest.fn()} />);

  expect(await screen.findByText('all.ts')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Status' })).toBeTruthy();
  expect(screen.getByRole('link', { name: /GitHub PR #42/ }).getAttribute('href')).toContain('/pull/42');
  const select = screen.getByRole('combobox', { name: 'Review scope' });
  expect(screen.getAllByRole('option').map(option => (option as HTMLOptionElement).value))
    .toEqual(['', first, second]);
  fireEvent.click(screen.getByRole('button', { name: 'Verified behavior' }));
  expect(openExpandableMediaDialog).toHaveBeenCalledWith({ src: attachment, kind: 'image', title: 'Verified behavior' });

  fireEvent.change(select, { target: { value: first } });
  expect(await screen.findByText('one.ts')).toBeTruthy();
  expect(screen.queryByText('all.ts')).toBeNull();
  expect(p1_systemTools.system).toHaveBeenLastCalledWith(expect.objectContaining({ commit_sha: first }), expect.any(String), expect.any(Object));
});

it('keeps the review open when the branch comparison has no pending changes', async () => {
  const url = 'https://github.com/org/repo/compare/master...dev-swarm';
  const onUnavailable = jest.fn();
  jest.mocked(p1_systemTools.system).mockResolvedValue({
    success: true,
    data: {
      action: 'review_dev_swarm', success: true, projects: [],
      swarm_review: { url, head: first, commits: [], files: [] },
    },
  });

  render(<DevSwarmReview employeeId="employee" path="/repo" onClose={jest.fn()} onUnavailable={onUnavailable} />);

  expect((await screen.findByRole('link', { name: 'Compare on GitHub' })).getAttribute('href')).toBe(url);
  expect(screen.getByText('No changes on dev-swarm since the default branch.')).toBeTruthy();
  expect(onUnavailable).not.toHaveBeenCalled();
});
