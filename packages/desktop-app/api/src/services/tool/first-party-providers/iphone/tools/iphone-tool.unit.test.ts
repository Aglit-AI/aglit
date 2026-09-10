import fs from 'fs';
import os from 'os';
import path from 'path';

import { IphoneTool } from './iphone-tool';

jest.mock('../../common/tart-guest-gateway', () => ({
  rewriteTartGuestBridgeUrl: (url: string) => String(url || '').replace(/\/$/, ''),
  discoverGuestDefaultGateway: () => null,
  isTartVmnetGateway: () => false,
}));

const textResponse = (payload: unknown, init?: { status?: number }): Response =>
  ({
    ok: (init?.status ?? 200) >= 200 && (init?.status ?? 200) < 300,
    status: init?.status ?? 200,
    text: async () => JSON.stringify(payload),
  }) as Response;

const resultText = (result: Awaited<ReturnType<IphoneTool['execute']>>): string =>
  Array.isArray(result.content) && result.content[0]?.type === 'text'
    ? String(result.content[0].text ?? '')
    : '';

describe('IphoneTool device access', () => {
  const originalFetch = global.fetch;
  const originalManagedDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;
  const originalManagedDeviceRegistryFile = process.env.AGLIT_MANAGED_DEVICE_REGISTRY_FILE;
  const originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalManagedDeviceId === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE_ID;
    } else {
      process.env.AGLIT_MANAGED_DEVICE_ID = originalManagedDeviceId;
    }
    if (originalManagedDeviceRegistryFile === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE_REGISTRY_FILE;
    } else {
      process.env.AGLIT_MANAGED_DEVICE_REGISTRY_FILE = originalManagedDeviceRegistryFile;
    }
    if (originalUserDataPath === undefined) {
      delete process.env.AGLIT_USER_DATA_PATH;
    } else {
      process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
    }
    jest.restoreAllMocks();
  });

  it('forwards explicit opposite landscape through the existing native action', async () => {
    global.fetch = jest.fn(async (url: string) => textResponse(String(url).endsWith('/devices')
      ? { ok: true, devices: [{ udid: 'connected-udid' }] } : { ok: true })) as typeof fetch;
    const result = await new IphoneTool().execute({
      action: 'set_orientation', udid: 'connected-udid', orientation: 'LANDSCAPE_RIGHT',
      bundle_id: 'ai.aglit.mobile', bridge_url: 'http://127.0.0.1:51873',
    });
    expect(result.isError).toBe(false);
    const call = (global.fetch as jest.Mock).mock.calls.find(call => String(call[0]).endsWith('/mobile-action'));
    expect(JSON.parse(call[1].body)).toMatchObject({
      action: 'set-orientation', udid: 'connected-udid', orientation: 'LANDSCAPE_RIGHT', bundleId: 'ai.aglit.mobile',
    });
  });

  it('lists devices through the bridge devices endpoint', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({ action: 'list' });

    expect(result.isError).toBe(false);
    expect(resultText(result)).toContain('1 device available');
    expect((result._meta as any)?.result).toMatchObject({
      action: 'list',
      success: true,
      devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(String((global.fetch as jest.Mock).mock.calls[0][0])).toContain('/devices');
  });

  it('uses the managed registry bridge URL when the caller does not specify one', async () => {
    process.env.AGLIT_MANAGED_DEVICE_ID = 'managed-device';
    jest.spyOn(IphoneTool.prototype as any, 'readManagedDeviceRegistry').mockReturnValue([
      {
        deviceId: 'managed-device',
        iosDevices: [
          {
            udid: 'configured-udid',
            bridgeUrl: 'http://192.168.2.1:51873/',
          },
        ],
      },
    ]);
    global.fetch = jest.fn(async () =>
      textResponse({
        ok: true,
        devices: [{ udid: 'configured-udid', name: 'Aglit iPhone' }],
      })
    ) as typeof fetch;

    const result = await new IphoneTool().execute({ action: 'list' });

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result).toMatchObject({
      bridgeUrl: 'http://192.168.2.1:51873',
      devices: [{ udid: 'configured-udid', name: 'Aglit iPhone' }],
    });
    expect(global.fetch).toHaveBeenCalledWith(
      'http://192.168.2.1:51873/devices',
      expect.any(Object)
    );
  });

  it('loads the managed registry from the supervised runtime path', async () => {
    const runtimeDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-iphone-registry-test-'));
    const registryPath = path.join(runtimeDirectory, 'managed-device-registry.json');
    fs.writeFileSync(
      registryPath,
      JSON.stringify([
        {
          deviceId: 'supervised-device',
          iosDevices: [
            {
              udid: 'supervised-udid',
              bridgeUrl: 'http://192.168.2.1:51873',
            },
          ],
        },
      ])
    );
    process.env.AGLIT_MANAGED_DEVICE_ID = 'supervised-device';
    process.env.AGLIT_MANAGED_DEVICE_REGISTRY_FILE = registryPath;
    global.fetch = jest.fn(async () =>
      textResponse({
        ok: true,
        devices: [{ udid: 'supervised-udid', name: 'Physical iPhone' }],
      })
    ) as typeof fetch;

    try {
      const result = await new IphoneTool().execute({ action: 'list' });

      expect(result.isError).toBe(false);
      expect((result._meta as any)?.result).toMatchObject({
        bridgeUrl: 'http://192.168.2.1:51873',
        devices: [{ udid: 'supervised-udid', name: 'Physical iPhone' }],
      });
    } finally {
      fs.rmSync(runtimeDirectory, { recursive: true, force: true });
    }
  });

  it('fails device actions when the host bridge has no connected iPhone', async () => {
    process.env.AGLIT_MANAGED_DEVICE_ID = 'unknown-managed-device';
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({ ok: true, devices: [] });
      }
      return textResponse({ ok: true });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'launch',
      bundleId: 'ai.aglit.mobile',
      bridgeUrl: 'http://127.0.0.1:1',
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('No connected iPhone');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('includes configured managed-device iPhones when the bridge list is empty', async () => {
    process.env.AGLIT_MANAGED_DEVICE_ID = '6274c588cc041450';
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({ ok: true, devices: [] });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({ action: 'list' });

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result).toMatchObject({
      devices: [],
      configuredDevices: [
        expect.objectContaining({
          udid: '00000000-0000000000000000',
          configured: true,
        }),
      ],
    });
    expect(resultText(result)).toContain('0 devices available');
  });

  it('fails closed when the packaged runtime has no exact bridge configuration', async () => {
    process.env.AGLIT_MANAGED_DEVICE_ID = '6274c588cc041450';
    jest.spyOn(IphoneTool.prototype as any, 'readManagedDeviceRegistry').mockReturnValue([]);
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({ ok: true, devices: [] });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({ action: 'list' });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('No host iOS bridge is configured');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('uses configured managed-device UDID as a direct retry fallback', async () => {
    process.env.AGLIT_MANAGED_DEVICE_ID = '6274c588cc041450';
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({ ok: true, devices: [] });
      }
      if (rawUrl.endsWith('/launch')) {
        return textResponse({ ok: false, error: 'Device not found', requestBody: init?.body });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'launch',
      bundleId: 'ai.aglit.mobile',
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('Device not found');
    expect(JSON.parse(String((global.fetch as jest.Mock).mock.calls[1][1]?.body))).toMatchObject({
      udid: '00000000-0000000000000000',
      bundleId: 'ai.aglit.mobile',
    });
  });

  it('rejects caller-supplied UDIDs that are not currently listed by the bridge', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      return textResponse({ ok: true });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'unlock',
      udid: 'unlisted-udid',
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('unlisted-udid');
    expect(resultText(result)).toContain('not connected');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('allows actions against a connected iPhone returned by the bridge', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/launch')) {
        return textResponse({ ok: true, launched: true, requestBody: init?.body });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'launch',
      udid: 'connected-udid',
      bundleId: 'ai.aglit.mobile',
    });

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result).toMatchObject({
      action: 'launch',
      success: true,
      launched: true,
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('stores screenshots in the agent session directory with a scoped asset URI', async () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-iphone-tool-test-'));
    process.env.AGLIT_USER_DATA_PATH = userDataPath;
    const bridgeOutputPath = path.join(
      userDataPath,
      'sessions',
      'iphone-session',
      'iphone',
      'legacy-screenshot.png'
    );
    fs.mkdirSync(path.dirname(bridgeOutputPath), { recursive: true });
    fs.writeFileSync(bridgeOutputPath, 'fake-png');
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/screenshot')) {
        return textResponse({ ok: true, outputPath: bridgeOutputPath });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute(
      {
        action: 'screenshot',
        udid: 'connected-udid',
      },
      {
        id: 'tool-1',
        agentId: 'root-agent',
        sessionId: 'iphone-session',
      }
    );

    expect(result.isError).toBe(false);
    const outputPath = (result._meta as any)?.result?.outputPath;
    expect(outputPath).toContain(
      path.join(userDataPath, 'agents', 'root-agent', 'sessions', 'iphone-session', 'iphone')
    );
    expect((result._meta as any)?.result?.sessionAssetUri).toMatch(
      /^\/session-assets\/root-agent\/iphone-session\/iphone\/iphone-.*\.png$/
    );
    expect(fs.readFileSync(outputPath, 'utf8')).toBe('fake-png');
    expect(fs.existsSync(bridgeOutputPath)).toBe(false);
    expect((result._meta as any)?.result?.pngBase64).toBeUndefined();
  });

  it('returns a tool error when the connected iPhone is locked and unlock fails', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        return textResponse({
          ok: false,
          error: 'Device is password protected. Please unlock and retry',
          note: 'Passcode unlock requires WebDriverAgent or an iOS version with CoreDevice universal HID support.',
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'unlock',
      udid: 'connected-udid',
      passcode: '000000',
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('Device is password protected');
    expect((result._meta as any)?.result).toMatchObject({
      action: 'unlock',
      success: false,
      ok: false,
      error: 'Device is password protected. Please unlock and retry',
    });
  });

  it('forwards a coordinate press with duration as one serialized bridge action', async () => {
    let actionPayload: Record<string, unknown> | null = null;
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        actionPayload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return textResponse({ ok: true });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'press',
      udid: 'connected-udid',
      x: 196,
      y: 350,
      duration: 1.5,
      bundleId: 'com.apple.springboard',
      systemUi: true,
    });

    expect(result.isError).toBe(false);
    expect(actionPayload).toMatchObject({
      action: 'press',
      udid: 'connected-udid',
      x: 196,
      y: 350,
      duration: 1.5,
      bundleId: 'com.apple.springboard',
      systemUi: true,
    });
  });

  it('returns a tool error when the host bridge request times out', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      const error = new Error('This operation was aborted');
      error.name = 'AbortError';
      throw error;
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'screenshot',
      udid: 'connected-udid',
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('Host iOS bridge POST /screenshot timed out');
  });

  it('launches Expo dev client with normalized dev-client URL parameters', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/launch')) {
        return textResponse({ ok: true, requestBody: init?.body });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        return textResponse({
          ok: true,
          source:
            '<XCUIElementTypeApplication><XCUIElementTypeStaticText value="abc.exp.direct" /></XCUIElementTypeApplication>',
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'launch_dev_client',
      udid: 'connected-udid',
      bundleId: 'ai.aglit.mobile',
      initialUrl: 'https://abc.exp.direct',
    });

    expect(result.isError).toBe(false);
    const body = JSON.parse(String((global.fetch as jest.Mock).mock.calls[1][1]?.body));
    expect(body).toMatchObject({
      udid: 'connected-udid',
      bundleId: 'ai.aglit.mobile',
    });
    expect(body.env.AGLIT_EXPO_INITIAL_URL).toContain('disableOnboarding=1');
    expect(body.env.AGLIT_EXPO_INITIAL_URL).toContain('lazy=false');
    expect(body.payloadUrl).toContain('expo-development-client');
    const verificationBody = JSON.parse(String((global.fetch as jest.Mock).mock.calls[2][1]?.body));
    expect(verificationBody).toMatchObject({
      action: 'source',
      bundleId: 'ai.aglit.mobile',
      keepSession: true,
    });
    expect((result._meta as any)?.result).toMatchObject({
      launchVerified: true,
      requestedUrlObserved: true,
      verificationAttempts: 1,
    });
  });

  it('fails launch_dev_client when the physical phone remains on no development servers found', async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/launch')) {
        return textResponse({ ok: true, launched: true });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        return textResponse({
          ok: true,
          source:
            '<XCUIElementTypeApplication><XCUIElementTypeStaticText value="No development servers found" /><XCUIElementTypeTextField value="http://192.168.64.1:8081/?disableOnboarding=1&amp;lazy=false" /></XCUIElementTypeApplication>',
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const resultPromise = new IphoneTool().execute({
      action: 'launch_dev_client',
      udid: 'connected-udid',
      bundleId: 'ai.aglit.mobile',
      initialUrl: 'http://192.168.64.1:8081/',
    });
    await jest.runAllTimersAsync();
    const result = await resultPromise;
    jest.useRealTimers();

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('No development servers found');
    expect((result._meta as any)?.result).toMatchObject({
      launchVerified: false,
      verificationAttempts: 8,
    });
  });

  it('allows the Expo launcher time to transition after initially showing no servers', async () => {
    jest.useFakeTimers();
    let sourceCalls = 0;
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({ ok: true, devices: [{ udid: 'connected-udid' }] });
      }
      if (rawUrl.endsWith('/launch')) {
        return textResponse({ ok: true });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        sourceCalls += 1;
        return textResponse({
          ok: true,
          source:
            sourceCalls === 1
              ? '<XCUIElementTypeApplication><XCUIElementTypeStaticText value="No development servers found" /></XCUIElementTypeApplication>'
              : '<XCUIElementTypeApplication><XCUIElementTypeButton value="Aglit Home" /></XCUIElementTypeApplication>',
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const resultPromise = new IphoneTool().execute({
      action: 'launch_dev_client',
      udid: 'connected-udid',
      bundleId: 'ai.aglit.mobile',
      initialUrl: 'http://192.168.8.169:8081/',
    });
    await jest.runAllTimersAsync();
    const result = await resultPromise;
    jest.useRealTimers();

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result).toMatchObject({
      launchVerified: true,
      appContentVisible: true,
      verificationAttempts: 2,
    });
  });

  it('sets a native text field value through p1_iphone', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        const requestBody = JSON.parse(String(init?.body));
        return textResponse({
          ok: true,
          verified: true,
          expectedValue: requestBody.text,
          actualValue: requestBody.text,
          requestBody: init?.body,
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'set_value',
      udid: 'connected-udid',
      text: 'http://192.168.8.169:28084',
      selector: 'XCUIElementTypeTextField',
    });

    expect(result.isError).toBe(false);
    const body = JSON.parse(String((global.fetch as jest.Mock).mock.calls[1][1]?.body));
    expect(body).toMatchObject({
      udid: 'connected-udid',
      action: 'set-value',
      text: 'http://192.168.8.169:28084',
      selector: 'XCUIElementTypeTextField',
      clearBeforeSet: true,
      verifyExact: true,
    });
  });

  it('fails set_value when the bridge cannot verify the exact field value', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({ ok: true, devices: [{ udid: 'connected-udid' }] });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        return textResponse({
          ok: false,
          verified: false,
          expectedValue: 'allen@aglit.ai',
          actualValue: 'allen@aglit.ai',
          error: 'Text field value did not match expected value; refusing to continue',
          proof: { ok: true, outputPath: '/tmp/text-mismatch.png' },
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'set_value',
      udid: 'connected-udid',
      text: 'allen@aglit.ai',
      selector: 'XCUIElementTypeTextField',
    });

    expect(result.isError).toBe(true);
    expect((result._meta as any)?.result).toMatchObject({
      success: false,
      verified: false,
      expectedValue: 'allen@aglit.ai',
      actualValue: 'allen@aglit.ai',
      proof: { outputPath: '/tmp/text-mismatch.png' },
    });
  });

  it('returns accessibility source through p1_iphone', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        return textResponse({
          ok: true,
          source: '<XCUIElementTypeApplication name="Aglit AI" />',
          requestBody: init?.body,
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'source',
      udid: 'connected-udid',
      bundleId: 'ai.aglit.mobile',
    });

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result).toMatchObject({
      action: 'source',
      success: true,
      source: '<XCUIElementTypeApplication name="Aglit AI" />',
    });
    const body = JSON.parse(String((global.fetch as jest.Mock).mock.calls[1][1]?.body));
    expect(body).toMatchObject({
      udid: 'connected-udid',
      action: 'source',
      bundleId: 'ai.aglit.mobile',
    });
  });

  it('starts a host Metro proxy through p1_iphone', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/metro-proxy/start')) {
        return textResponse({
          ok: true,
          url: 'http://192.168.8.169:28084',
          requestBody: init?.body,
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'start_metro_proxy',
      udid: 'connected-udid',
      targetHost: 'TAILNET_IP',
      targetPort: 8081,
      listenHost: '0.0.0.0',
      listenPort: 28084,
      advertisedHost: '192.168.8.169',
    });

    expect(result.isError).toBe(false);
    const body = JSON.parse(String((global.fetch as jest.Mock).mock.calls[1][1]?.body));
    expect(body).toMatchObject({
      udid: 'connected-udid',
      targetHost: 'TAILNET_IP',
      targetPort: 8081,
      listenHost: '0.0.0.0',
      listenPort: 28084,
      advertisedHost: '192.168.8.169',
    });
  });

  it('captures a screenshot series through p1_iphone', async () => {
    const writeFileSync = jest.spyOn(require('fs'), 'writeFileSync').mockImplementation(() => {});
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/screenshot')) {
        return textResponse({
          ok: true,
          pngBase64: Buffer.from('png').toString('base64'),
          backend: 'test-screenshot',
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'screenshot_series',
      udid: 'connected-udid',
      outputPrefix: '/tmp/iphone-series',
      count: 2,
      intervalMs: 1000,
    });

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result).toMatchObject({
      action: 'screenshot_series',
      success: true,
      captures: [
        { ok: true, outputPath: '/tmp/iphone-series-01.png' },
        { ok: true, outputPath: '/tmp/iphone-series-02.png' },
      ],
    });
    expect(writeFileSync).toHaveBeenCalledTimes(2);
  });

  it('taps and captures follow-up screenshots through p1_iphone', async () => {
    jest.spyOn(require('fs'), 'writeFileSync').mockImplementation(() => {});
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        return textResponse({ ok: true, requestBody: init?.body });
      }
      if (rawUrl.endsWith('/screenshot')) {
        return textResponse({
          ok: true,
          pngBase64: Buffer.from('png').toString('base64'),
          backend: 'test-screenshot',
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'tap_and_watch',
      udid: 'connected-udid',
      x: 590,
      y: 1090,
      outputPrefix: '/tmp/iphone-tap-watch',
      count: 1,
      intervalMs: 1000,
      requireVisualChange: false,
    });

    expect(result.isError).toBe(false);
    const tapCall = (global.fetch as jest.Mock).mock.calls.find(([url, init]) => {
      if (!String(url).endsWith('/mobile-action')) return false;
      try {
        return JSON.parse(String(init?.body)).action === 'tap';
      } catch {
        return false;
      }
    });
    expect(tapCall).toBeDefined();
    const tapBody = JSON.parse(String(tapCall?.[1]?.body));
    expect(tapBody).toMatchObject({
      udid: 'connected-udid',
      action: 'tap',
      x: 590,
      y: 1090,
    });
    expect((result._meta as any)?.result).toMatchObject({
      action: 'tap_and_watch',
      success: true,
      captures: [{ ok: true, outputPath: '/tmp/iphone-tap-watch-01.png' }],
    });
  });
});
