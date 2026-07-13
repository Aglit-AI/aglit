import fs from 'node:fs';
import path from 'node:path';

describe('public live-stream runtime recovery polling', () => {
  const source = fs.readFileSync(path.join(__dirname, 'useLiveStreamUI.ts'), 'utf8');

  it('single-flights state polling and uses bounded timeout backoff', () => {
    expect(source).toContain('if (cancelled || pollInFlight) return');
    expect(source).toContain('pollInFlight = true');
    expect(source).toContain('pollInFlight = false');
    expect(source).toContain("message.includes('no healthy runtime generation is available')");
    expect(source).toContain('Math.min(12_000');
    expect(source).not.toContain('const interval = window.setInterval');
  });

  it('keeps an opened desktop surface mounted when provider/runtime status stops', () => {
    expect(source).toContain(
      '!isDesktopStream(stream) || !canRenderInLiveStreamSurface(stream)'
    );
    expect(source).toContain(
      '!desktopStream?.streamId || !canRenderInLiveStreamSurface(desktopStream)'
    );
    expect(source).not.toContain(
      "if (!isDesktopStream(activeStream) || isStreamRunning(activeStream))"
    );
    expect(source).toContain('const handleCloseLiveStream = useCallback(() => {');
    expect(source).toContain('setDesktopStreamPinned(false);');
  });
});
