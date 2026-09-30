import {
  buildMobileRemoteDesktopControlLeaseKey,
  canDispatchRemoteDesktopInput,
  clearMobileRemoteDesktopControlLease,
  formatRemoteDesktopControlBanner,
  nextRemoteDesktopControlOwner,
  nextRemoteDesktopInputControlUiState,
  shouldShowRemoteDesktopControlBanner,
  shouldRestoreMobileRemoteDesktopControlLease,
  rememberMobileRemoteDesktopControlLease,
  resolvePrimaryDesktopStreamBanner,
  resolveRemoteDesktopControlBanner,
  DEMO_DEVICE_HIRE_TEAM_CTA_LABEL,
  isDemoDesktopStreamDevice,
  DEMO_DEVICE_SENSITIVE_INFO_WARNING,
  viewerHasRemoteDesktopControl,
  viewerReclaimsRemoteDesktopControlOnHello,
} from './remoteDesktopInputControl';

describe('remote desktop input control', () => {
  it('fails closed until the desktop viewer owns the input seat', () => {
    expect(
      canDispatchRemoteDesktopInput({
        streamType: 'desktop',
        control: { hasControl: false },
      })
    ).toBe(false);
    expect(
      canDispatchRemoteDesktopInput({
        streamType: 'desktop',
        control: { hasControl: true },
      })
    ).toBe(true);
    expect(
      canDispatchRemoteDesktopInput({
        streamType: 'browser',
        control: { hasControl: false },
      })
    ).toBe(true);
    expect(
      canDispatchRemoteDesktopInput({
        streamType: 'desktop',
        control: { hasControl: false },
        isRegisteredPeripheral: true,
      })
    ).toBe(true);
  });

  it('restores an unexpired physical-mobile control lease and clears expiry', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => {
        values.delete(key);
      },
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const key = buildMobileRemoteDesktopControlLeaseKey({
      deviceId: 'device-1',
      streamId: 'display-1',
      viewerEmail: 'Allen@aglit.ai',
    });
    expect(key).toBe('aglit-mobile-desktop-control:allen%40aglit.ai:device-1:display-1');
    rememberMobileRemoteDesktopControlLease({ key, now: 1_000, storage });
    expect(shouldRestoreMobileRemoteDesktopControlLease({ key, now: 2_000, storage })).toBe(true);
    expect(
      shouldRestoreMobileRemoteDesktopControlLease({
        key,
        now: 10 * 60_000 + 1_001,
        storage,
      })
    ).toBe(false);
    rememberMobileRemoteDesktopControlLease({ key, now: 2_000, storage });
    clearMobileRemoteDesktopControlLease({ key, storage });
    expect(shouldRestoreMobileRemoteDesktopControlLease({ key, now: 2_001, storage })).toBe(false);
  });

  it('shows control ownership on mobile only when the stream is fullscreen', () => {
    const warning = 'maya@aglit.ai is controlling this desktop';

    expect(
      shouldShowRemoteDesktopControlBanner({
        warning,
        mobileClient: true,
        isFullscreenLike: false,
      })
    ).toBe(false);
    expect(
      shouldShowRemoteDesktopControlBanner({
        warning,
        demoWarning: DEMO_DEVICE_SENSITIVE_INFO_WARNING,
        mobileClient: true,
        isFullscreenLike: false,
      })
    ).toBe(true);
    expect(
      shouldShowRemoteDesktopControlBanner({
        warning,
        mobileClient: true,
        isFullscreenLike: true,
      })
    ).toBe(true);
    expect(
      shouldShowRemoteDesktopControlBanner({
        warning,
        mobileClient: false,
        isFullscreenLike: false,
      })
    ).toBe(true);
  });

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

  it('keeps an active viewer in control until another viewer explicitly takes control', () => {
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        connectedEmails: ['allen@aglit.ai'],
        connectedViewerCount: 2,
        ownerEmail: 'allen@aglit.ai',
        ownerViewerActive: true,
        ownerViewerSessionId: 'viewer-before-background',
        resolvedViewerCount: 2,
        viewerEmail: 'Allen@aglit.ai',
        viewerSessionId: 'viewer-after-foreground',
      })
    ).toBe(false);
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        connectedEmails: ['allen@aglit.ai', 'maya@aglit.ai'],
        connectedViewerCount: 2,
        ownerEmail: 'allen@aglit.ai',
        ownerViewerActive: false,
        ownerViewerSessionId: 'viewer-before-background',
        resolvedViewerCount: 2,
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-after-foreground',
      })
    ).toBe(false);
  });

  it('lets the sole resolved owner account reclaim a suspended live session', () => {
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        connectedEmails: ['allen@aglit.ai'],
        connectedViewerCount: 2,
        ownerEmail: 'allen@aglit.ai',
        ownerViewerActive: false,
        ownerViewerSessionId: 'viewer-before-background',
        resolvedViewerCount: 2,
        viewerEmail: 'Allen@aglit.ai',
        viewerSessionId: 'viewer-after-foreground',
      })
    ).toBe(true);
    expect(
      viewerReclaimsRemoteDesktopControlOnHello({
        connectedEmails: ['allen@aglit.ai'],
        connectedViewerCount: 2,
        ownerEmail: 'allen@aglit.ai',
        ownerViewerActive: false,
        ownerViewerSessionId: 'viewer-before-background',
        resolvedViewerCount: 1,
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
        connectedEmails: [],
        connectedViewerCount: 1,
        hasControl: false,
        ownerEmail: null,
        viewerEmail: 'allen@aglit.ai',
        viewerSessionId: 'viewer-mobile',
      })
    ).toEqual({
      showTakeControl: true,
      warning: 'Take control to use this desktop',
    });
    expect(
      resolveRemoteDesktopControlBanner({
        canTakeControl: true,
        connected: true,
      })
    ).toEqual({
      showTakeControl: true,
      warning: 'Take control to use this desktop',
    });
    expect(
      resolveRemoteDesktopControlBanner({
        canTakeControl: true,
        connected: false,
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
      warning: null,
    });
  });

  it('uses the selected stream device tag instead of the viewer demo setting', () => {
    const devices = [
      { deviceId: 'milly', tags: ['demo', 'milly'] },
      { deviceId: 'agle', tags: ['dev-box'] },
    ];
    expect(
      isDemoDesktopStreamDevice({
        deviceId: 'milly',
        devices,
        fallbackIsDemoComputer: false,
      })
    ).toBe(true);
    expect(
      isDemoDesktopStreamDevice({
        deviceId: 'agle',
        devices,
        fallbackIsDemoComputer: true,
      })
    ).toBe(false);
    expect(
      isDemoDesktopStreamDevice({
        deviceId: 'unknown',
        devices,
        fallbackIsDemoComputer: true,
      })
    ).toBe(true);
  });

  it('keeps the demo-device warning beside the control message and action', () => {
    expect(DEMO_DEVICE_HIRE_TEAM_CTA_LABEL).toBe('Ask Milly about hiring a team');
    expect(
      resolvePrimaryDesktopStreamBanner({
        canTakeControl: true,
        connected: true,
        isDemoComputer: true,
        state: {
          connectedEmails: ['maya@aglit.ai'],
          hasControl: false,
          ownerEmail: 'maya@aglit.ai',
          viewerEmail: 'allen@aglit.ai',
        },
      })
    ).toEqual({
      showTakeControl: true,
      showAskMillyCta: true,
      warning: 'maya@aglit.ai is controlling this desktop',
      demoWarning: DEMO_DEVICE_SENSITIVE_INFO_WARNING,
    });
  });

  it('does not show the demo-device warning on non-demo computers', () => {
    expect(
      resolvePrimaryDesktopStreamBanner({
        canTakeControl: true,
        connected: true,
        isDemoComputer: false,
      })
    ).toEqual({
      showTakeControl: true,
      showAskMillyCta: false,
      warning: 'Take control to use this desktop',
      demoWarning: null,
    });
  });
});
