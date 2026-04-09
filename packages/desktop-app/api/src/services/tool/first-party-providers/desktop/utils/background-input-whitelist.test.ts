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

  it('does not force background-only Meridian input when background input is disabled', () => {
    delete process.env.AGLIT_BACKGROUND_INPUT_ENABLED;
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

  it('does not force Meridian into background-only input when background input is enabled', () => {
    process.env.AGLIT_BACKGROUND_INPUT_ENABLED = 'true';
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
});
