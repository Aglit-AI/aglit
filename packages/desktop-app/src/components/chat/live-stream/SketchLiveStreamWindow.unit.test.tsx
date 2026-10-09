import type { LiveStream } from '@aglit-ai/types';
import { fireEvent, render, screen } from '@testing-library/react';

import { SketchLiveStreamWindow } from './SketchLiveStreamWindow';

const mockEditorLoaded = jest.fn();
jest.mock('./SketchLiveStreamWindowContent', () => {
  mockEditorLoaded();
  const React = jest.requireActual('react');
  return {
    SketchLiveStreamWindow: ({ event, onClose }: { event: LiveStream; onClose: () => void }) =>
      React.createElement('button', { onClick: onClose }, `Sketch ${event.streamId}`),
  };
});

it('loads the editor only when a sketch opens and preserves its event and close action', async () => {
  expect(mockEditorLoaded).not.toHaveBeenCalled();
  const close = jest.fn();
  render(
    <SketchLiveStreamWindow event={{ streamId: 'existing-canvas' } as LiveStream} onClose={close} />
  );
  expect(screen.getByRole('status', { name: 'Loading sketch' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Sketch existing-canvas' }));
  expect(mockEditorLoaded).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});
