import {
  formatRemoteDesktopControlBanner,
  nextRemoteDesktopControlOwner,
  nextRemoteDesktopInputControlUiState,
  viewerHasRemoteDesktopControl,
  viewerReclaimsRemoteDesktopControlOnHello,
} from './remoteDesktopInputControl';

describe('remote desktop input control', () => {
  it('does not let another tab of the same account dispatch while one tab has exclusive input', () => {
    expect(
      viewerHasRemoteDesktopControl({
        ownerEmail: 'Allen@aglit.ai',
        ownerViewerSessionId: 'viewer-web',
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-phone',
        liveViewerCount: 2,
      })
    ).toBe(false);
    expect(
      viewerHasRemoteDesktopControl({
        ownerEmail: 'Allen@aglit.ai',
        ownerViewerSessionId: 'viewer-web',
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-web',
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

  it('does not hand a reserved desktop to another employee', () => {
    expect(
      viewerHasRemoteDesktopControl({
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: null,
        viewerEmail: 'maya@aglit.ai',
        viewerSessionId: 'viewer-b',
        liveViewerCount: 1,
      })
    ).toBe(false);
  });

  it('keeps the only remaining tab in control when the previous session id is stale', () => {
    expect(
      viewerHasRemoteDesktopControl({
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: 'viewer-old',
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-new',
        liveViewerCount: 1,
      })
    ).toBe(true);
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

  it('reserves the owner account when they remount instead of handing the mouse to another employee', () => {
    expect(
      nextRemoteDesktopControlOwner({
        previousOwnerEmail: 'allen@aglit.ai',
        previousOwnerViewerSessionId: 'viewer-a',
        remainingViewerSessionIds: ['viewer-b'],
        viewerEmails: new Map([['viewer-b', 'maya@aglit.ai']]),
      })
    ).toEqual({
      ownerEmail: 'allen@aglit.ai',
      ownerViewerSessionId: null,
    });
  });

  it('hands control to a remaining viewer when the owner had no account email', () => {
    expect(
      nextRemoteDesktopControlOwner({
        previousOwnerEmail: null,
        previousOwnerViewerSessionId: 'viewer-a',
        remainingViewerSessionIds: ['viewer-b'],
        viewerEmails: new Map([['viewer-b', 'maya@aglit.ai']]),
      })
    ).toEqual({
      ownerEmail: 'maya@aglit.ai',
      ownerViewerSessionId: 'viewer-b',
    });
  });

  it('lets the reserved owner reclaim control on hello and blocks a different account', () => {
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: null,
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-a-reconnect',
      })
    ).toBe(true);
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: null,
        viewerEmail: 'maya@aglit.ai',
        viewerSessionId: 'viewer-b',
      })
    ).toBe(false);
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        ownerEmail: 'maya@aglit.ai',
        ownerViewerSessionId: 'viewer-b',
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-a-reconnect',
      })
    ).toBe(false);
  });

  it('keeps a live viewer in control until another viewer explicitly takes control', () => {
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        connectedEmails: ['allen@aglit.ai'],
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: 'viewer-before-background',
        viewerEmail: 'Allen@aglit.ai',
        viewerSessionId: 'viewer-after-foreground',
      })
    ).toBe(false);
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        connectedEmails: ['allen@aglit.ai', 'maya@aglit.ai'],
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: 'viewer-before-background',
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-after-foreground',
      })
    ).toBe(false);
  });

  it('allows the same account to reclaim an unoccupied reserved seat', () => {
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        connectedEmails: ['allen@aglit.ai'],
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: null,
        viewerEmail: 'Allen@aglit.ai',
        viewerSessionId: 'viewer-after-owner-left',
      })
    ).toBe(true);
  });

  it('keeps Take control from being overwritten by a stale not-controller snapshot', () => {
    expect(
      nextRemoteDesktopInputControlUiState({
        incoming: {
          connectedEmails: ['allen@aglit.ai', 'maya@aglit.ai'],
          hasControl: false,
          ownerEmail: 'maya@aglit.ai',
        },
        takeControlRequestedAt: 1_000,
        now: 1_200,
      })
    ).toEqual({
      state: {
        connectedEmails: ['allen@aglit.ai', 'maya@aglit.ai'],
        hasControl: true,
        ownerEmail: 'maya@aglit.ai',
      },
      takeControlRequestedAt: 1_000,
    });
    expect(
      nextRemoteDesktopInputControlUiState({
        incoming: {
          connectedEmails: ['allen@aglit.ai', 'maya@aglit.ai'],
          hasControl: true,
          ownerEmail: 'allen@aglit.ai',
        },
        takeControlRequestedAt: 1_000,
        now: 1_200,
      }).takeControlRequestedAt
    ).toBeNull();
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
        viewerEmail: 'allen@aglit.ai',
      })
    ).toEqual({
      showTakeControl: true,
      warning: 'maya@aglit.ai is controlling this desktop',
    });
    expect(
      formatRemoteDesktopControlBanner({
        connectedEmails: ['allen@aglit.ai'],
        connectedViewerCount: 2,
        hasControl: false,
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: 'viewer-web',
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-mobile',
      })
    ).toEqual({
      showTakeControl: true,
      warning: 'allen@aglit.ai is controlling this desktop',
    });
    expect(
      formatRemoteDesktopControlBanner({
        connectedEmails: ['allen@aglit.ai'],
        connectedViewerCount: 2,
        hasControl: false,
        ownerEmail: 'allen@aglit.ai',
        ownerViewerSessionId: 'viewer-mobile',
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-mobile',
      })
    ).toEqual({
      showTakeControl: false,
      warning: 'This desktop is also open in another tab',
    });
  });
});
