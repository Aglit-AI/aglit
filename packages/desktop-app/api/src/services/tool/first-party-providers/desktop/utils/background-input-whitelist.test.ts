describe('background input whitelist', () => {
  const loadModule = () => {
    jest.resetModules();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('./background-input-whitelist') as typeof import('./background-input-whitelist');
  };

  const originalEnabled = process.env.AGLIT_BACKGROUND_INPUT_ENABLED;

  afterEach(() => {
    if (originalEnabled === undefined) {
      delete process.env.AGLIT_BACKGROUND_INPUT_ENABLED;
    } else {
      process.env.AGLIT_BACKGROUND_INPUT_ENABLED = originalEnabled;
    }
    jest.resetModules();
  });

  it('allows an explicit opt-out from process-scoped macOS input', () => {
    process.env.AGLIT_BACKGROUND_INPUT_ENABLED = 'false';
    const { isBackgroundInputAllowed, shouldAvoidForegroundFallback } = loadModule();

    expect(
      isBackgroundInputAllowed({
        appId: 'com.meridian.desktop',
        action: 'click',
        platform: 'darwin',
      })
    ).toBe(false);
    expect(
      shouldAvoidForegroundFallback({
        appId: 'com.meridian.desktop',
        action: 'click',
        platform: 'darwin',
      })
    ).toBe(false);
  });

  it('uses process-scoped macOS input and forbids a foreground fallback by default', () => {
    delete process.env.AGLIT_BACKGROUND_INPUT_ENABLED;
    const { isBackgroundInputAllowed, shouldAvoidForegroundFallback } = loadModule();

    expect(
      isBackgroundInputAllowed({
        appId: 'com.meridian.desktop',
        action: 'click',
        platform: 'darwin',
      })
    ).toBe(true);
    expect(
      shouldAvoidForegroundFallback({
        appId: 'com.meridian.desktop',
        action: 'click',
        platform: 'darwin',
      })
    ).toBe(true);
  });
});
