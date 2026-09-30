import fs from 'node:fs';
import path from 'node:path';

const chatDialogSource = fs.readFileSync(path.resolve(__dirname, './ChatDialog.tsx'), 'utf8');

describe('ChatDialog collapsed stream order', () => {
  it('selects the outer stream without requesting chat expansion', () => {
    expect(chatDialogSource).toContain('onRequestStreamSelect?.();');
    expect(chatDialogSource).not.toContain('onRequestStreamSelect: _onRequestStreamSelect');
  });
  it('renders the injected desktop preview after normal stream thumbnails', () => {
    const mappedStreamsIndex = chatDialogSource.indexOf('{visibleCollapsedStreams.map(stream => {');
    const injectedDesktopIndex = chatDialogSource.lastIndexOf('{props.additionalStreamPreview}');

    expect(mappedStreamsIndex).toBeGreaterThanOrEqual(0);
    expect(injectedDesktopIndex).toBeGreaterThan(mappedStreamsIndex);
  });

  it('does not send mini-chat browser thumbnails to an unmounted live surface', () => {
    expect(chatDialogSource).toMatch(
      /liveSurfaceTargetRef=\{[\s\S]*?stream\.streamId === livePublicPaneStream\?\.streamId &&\s*!suppressPublicStreamPaneResolved/
    );
    expect(chatDialogSource).toMatch(
      /allowLiveWebRtcPreview=\{\s*!suppressPublicStreamPaneResolved/
    );
  });

  it('opens ended and failed stream thumbnails in the audit dialog', () => {
    expect(chatDialogSource).toContain(
      "if (stream.status === 'ended' || stream.status === 'error') {"
    );
    expect(chatDialogSource).toContain('setActivityDialogStream(stream);');
  });
});
