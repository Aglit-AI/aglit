import React from 'react';

import { fireEvent, render, screen } from '@testing-library/react';

import { TaskResults, TaskResultsEditor, readTaskResults } from './TaskResults';

const artifacts = readTaskResults([
  { title: 'Design', url: 'https://docs.google.com/document/d/example/edit', kind: 'link' },
  { title: 'Pull request', url: 'https://github.com/aglit-ai/aglit-ai/pull/1', kind: 'link' },
  { title: 'Screenshot', url: 'https://example.com/result.png', kind: 'image' },
]);
it('renders clickable titles without automatically fetching an external image', () => {
  const view = render(<TaskResults artifacts={artifacts} />);
  expect(screen.getByRole('link', { name: 'Design' })).toHaveAttribute('href', artifacts[0].url);
  expect(screen.queryByRole('img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show image preview' }));
  expect(screen.getByRole('img')).toHaveAttribute('src', artifacts[2].url);
  expect(screen.getByRole('img')).toHaveAttribute('crossorigin', 'anonymous');
  view.unmount();
});
it('allows adding optional labeled results and rejects unsafe stored data', () => {
  const change = jest.fn();
  render(<TaskResultsEditor artifacts={[]} onChange={change} disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add result link' }));
  expect(change).toHaveBeenCalledWith([{ title: '', url: '', kind: 'link' }]);
  expect(readTaskResults([{ title: 'Unsafe', url: 'javascript:alert(1)', kind: 'link' }])).toEqual(
    []
  );
});
