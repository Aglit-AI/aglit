import {
  formatRemoteDesktopControlBanner,
  nextRemoteDesktopControlOwner,
  viewerHasRemoteDesktopControl,
} from './remoteDesktopInputControl';

describe('remote desktop input control', () => {
  it('lets every session of the controlling account dispatch', () => {
    expect(
      viewerHasRemoteDesktopControl({
        ownerEmail: 'Allen@aglit.ai',
        ownerViewerSessionId: 'viewer-web',
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-phone',
      })
    ).toBe(true);
  });

  it('gives the take-control session input even if ownerEmail is still the previous account', () => {
    expect(
      viewerHasRemoteDesktopControl({
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: 'viewer-b',
        viewerEmail: 'maya@aglit.ai',
        viewerSessionId: 'viewer-b',
      })
    ).toBe(true);
  });

  it('blocks a different account until it takes control', () => {
    expect(
      viewerHasRemoteDesktopControl({
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: 'viewer-a',
        viewerEmail: 'maya@aglit.ai',
        viewerSessionId: 'viewer-b',
      })
    ).toBe(false);
  });

  it('falls back to the exact viewer session when emails are unknown', () => {
    expect(
      viewerHasRemoteDesktopControl({
        ownerEmail: null,
        ownerViewerSessionId: 'viewer-a',
        viewerEmail: null,
        viewerSessionId: 'viewer-a',
      })
    ).toBe(true);
    expect(
      viewerHasRemoteDesktopControl({
        ownerEmail: null,
        ownerViewerSessionId: 'viewer-a',
        viewerEmail: null,
        viewerSessionId: 'viewer-b',
      })
    ).toBe(false);
  });

  it('keeps control on another session of the same account when the owner disconnects', () => {
    expect(
      nextRemoteDesktopControlOwner({
        previousOwnerEmail: 'allen@aglit.ai',
        previousOwnerViewerSessionId: 'viewer-web',
        remainingViewerSessionIds: ['viewer-phone', 'viewer-maya'],
        viewerEmails: new Map([
          ['viewer-phone', 'allen@aglit.ai'],
          ['viewer-maya', 'maya@aglit.ai'],
        ]),
      })
    ).toEqual({
      ownerEmail: 'allen@aglit.ai',
      ownerViewerSessionId: 'viewer-phone',
    });
  });

  it('hands control to the next remaining viewer when the owner account leaves', () => {
    expect(
      nextRemoteDesktopControlOwner({
        previousOwnerEmail: 'allen@aglit.ai',
        previousOwnerViewerSessionId: 'viewer-a',
        remainingViewerSessionIds: ['viewer-b'],
        viewerEmails: new Map([['viewer-b', 'maya@aglit.ai']]),
      })
    ).toEqual({
      ownerEmail: 'maya@aglit.ai',
      ownerViewerSessionId: 'viewer-b',
    });
  });

  it('shows a faint multi-account warning and Take control only for other accounts', () => {
    expect(
      formatRemoteDesktopControlBanner({
        connectedEmails: ['allen@aglit.ai'],
        hasControl: true,
        ownerEmail: 'allen@aglit.ai',
      })
    ).toEqual({ showTakeControl: false, warning: null });
    expect(
      formatRemoteDesktopControlBanner({
        connectedEmails: ['maya@aglit.ai', 'allen@aglit.ai'],
        hasControl: true,
        ownerEmail: 'allen@aglit.ai',
      })
    ).toEqual({
      showTakeControl: false,
      warning: 'Multiple accounts are connected: allen@aglit.ai, maya@aglit.ai',
    });
    expect(
      formatRemoteDesktopControlBanner({
        connectedEmails: ['maya@aglit.ai', 'allen@aglit.ai'],
        hasControl: false,
        ownerEmail: 'maya@aglit.ai',
      })
    ).toEqual({
      showTakeControl: true,
      warning: 'maya@aglit.ai is controlling this desktop',
    });
  });
});
