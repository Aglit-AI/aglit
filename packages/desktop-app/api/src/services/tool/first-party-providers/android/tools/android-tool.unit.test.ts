import fs from 'fs';
import os from 'os';
import path from 'path';

import { AndroidTool, parseAdbDevices } from './android-tool';

const bufferResult = (stdout: string | Buffer, stderr = '') => ({
  stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
  stderr: Buffer.from(stderr),
});

const resultPayload = (result: Awaited<ReturnType<AndroidTool['execute']>>) =>
  (result._meta as any)?.result as Record<string, any>;

describe('AndroidTool', () => {
  it('foregrounds the resolved native launcher activity without Monkey or force-stop', async () => {
    const runAdb = jest
      .spyOn(AndroidTool.prototype as any, 'runAdb')
      .mockResolvedValueOnce(bufferResult('List of devices attached\nphone-1 device\n'))
      .mockResolvedValueOnce(bufferResult('ai.aglit.mobile/.MainActivity\n'))
      .mockResolvedValueOnce(bufferResult('Status: ok\nActivity: ai.aglit.mobile/.MainActivity'));
    const result = await new AndroidTool().execute({
      action: 'launch',
      serial: 'phone-1',
      packageName: 'ai.aglit.mobile',
    });
    expect(result.isError).toBe(false);
    expect(runAdb).toHaveBeenLastCalledWith([
      '-s',
      'phone-1',
      'shell',
      'am',
      'start',
      '-W',
      '-a',
      'android.intent.action.MAIN',
      '-c',
      'android.intent.category.LAUNCHER',
      '-n',
      'ai.aglit.mobile/.MainActivity',
    ]);
    expect(JSON.stringify(runAdb.mock.calls)).not.toMatch(/monkey|force-stop/);
  });

  it('does not launch a different package returned by activity resolution', async () => {
    const runAdb = jest
      .spyOn(AndroidTool.prototype as any, 'runAdb')
      .mockResolvedValueOnce(bufferResult('List of devices attached\nphone-1 device\n'))
      .mockResolvedValueOnce(bufferResult('other.package/.MainActivity\n'));
    const result = await new AndroidTool().execute({
      action: 'launch',
      serial: 'phone-1',
      packageName: 'ai.aglit.mobile',
    });
    expect(result.isError).toBe(true);
    expect(runAdb).toHaveBeenCalledTimes(2);
  });
  afterEach(() => {
    ((AndroidTool as any).streams as Map<string, unknown>).clear();
    jest.restoreAllMocks();
  });

  it('parses connected and unauthorized ADB devices with metadata', () => {
    expect(
      parseAdbDevices(
        'List of devices attached\nR5CT123 device product:dm3q model:SM_S918U device:dm3q transport_id:4\nemulator-5554 unauthorized transport_id:7\n'
      )
    ).toEqual([
      {
        serial: 'R5CT123',
        state: 'device',
        product: 'dm3q',
        model: 'SM_S918U',
        device: 'dm3q',
        transportId: '4',
      },
      {
        serial: 'emulator-5554',
        state: 'unauthorized',
        model: undefined,
        product: undefined,
        device: undefined,
        transportId: '7',
      },
    ]);
  });

  it('routes a coordinate press through one duration-aware ADB input action', async () => {
    const runAdb = jest
      .spyOn(AndroidTool.prototype as any, 'runAdb')
      .mockResolvedValueOnce(
        bufferResult('List of devices attached\nphone-1 device model:Pixel_9 transport_id:1\n')
      )
      .mockResolvedValueOnce(bufferResult(''));

    const result = await new AndroidTool().execute({
      action: 'press',
      serial: 'phone-1',
      x: 120.4,
      y: 300.6,
      duration: 1.5,
    });

    expect(result.isError).toBe(false);
    expect(runAdb).toHaveBeenLastCalledWith([
      '-s',
      'phone-1',
      'shell',
      'input',
      'swipe',
      '120',
      '301',
      '120',
      '301',
      '1500',
    ]);
    expect(resultPayload(result)).toMatchObject({
      action: 'press',
      success: true,
      serial: 'phone-1',
      durationMs: 1500,
    });
  });

  it('rejects an unlisted caller-supplied serial before issuing a device action', async () => {
    const runAdb = jest
      .spyOn(AndroidTool.prototype as any, 'runAdb')
      .mockResolvedValueOnce(
        bufferResult('List of devices attached\nphone-1 device model:Pixel_9 transport_id:1\n')
      );

    const result = await new AndroidTool().execute({
      action: 'launch',
      serial: 'guessed-device',
      packageName: 'ai.aglit.mobile',
    });

    expect(result.isError).toBe(true);
    expect((result.content as Array<Record<string, unknown>>)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('guessed-device is not connected'),
    });
    expect(runAdb).toHaveBeenCalledTimes(1);
  });

  it('persists ADB screenshots as session-scoped proof by default', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-android-tool-'));
    const previousUserData = process.env.AGLIT_USER_DATA_PATH;
    process.env.AGLIT_USER_DATA_PATH = userData;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('proof')]);
    jest
      .spyOn(AndroidTool.prototype as any, 'runAdb')
      .mockResolvedValueOnce(
        bufferResult('List of devices attached\nphone-1 device model:Pixel_9 transport_id:1\n')
      )
      .mockResolvedValueOnce(bufferResult(png));

    try {
      const result = await new AndroidTool().execute({ action: 'screenshot', serial: 'phone-1' }, {
        id: 'execution-1',
        sessionId: 'session-1',
        agentId: 'root-agent',
      } as any);
      const payload = resultPayload(result);
      expect(result.isError).toBe(false);
      expect(payload.outputPath).toContain(
        path.join('agents', 'root-agent', 'sessions', 'session-1', 'android')
      );
      expect(payload.sessionAssetUri).toBe(
        '/session-assets/root-agent/session-1/android/' + path.basename(payload.outputPath)
      );
      expect(fs.readFileSync(payload.outputPath)).toEqual(png);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
      if (previousUserData === undefined) delete process.env.AGLIT_USER_DATA_PATH;
      else process.env.AGLIT_USER_DATA_PATH = previousUserData;
    }
  });

  it('discovers ADB from the platform SDK when the desktop PATH omits it', () => {
    const home = path.join(os.tmpdir(), 'aglit-android-home');
    const expected =
      process.platform === 'darwin'
        ? path.join(home, 'Library', 'Android', 'sdk', 'platform-tools', 'adb')
        : process.platform === 'win32'
          ? path.join(home, 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe')
          : path.join(home, 'Android', 'Sdk', 'platform-tools', 'adb');
    const previousAndroidHome = process.env.ANDROID_HOME;
    const previousAndroidSdkRoot = process.env.ANDROID_SDK_ROOT;
    const previousLocalAppData = process.env.LOCALAPPDATA;
    const previousConfiguredPath = process.env.AGLIT_ANDROID_ADB_PATH;
    delete process.env.ANDROID_HOME;
    delete process.env.ANDROID_SDK_ROOT;
    delete process.env.LOCALAPPDATA;
    delete process.env.AGLIT_ANDROID_ADB_PATH;
    jest.spyOn(os, 'homedir').mockReturnValue(home);
    jest.spyOn(fs, 'existsSync').mockImplementation(candidate => candidate === expected);

    try {
      expect((new AndroidTool() as any).adbPath()).toBe(expected);
    } finally {
      if (previousAndroidHome === undefined) delete process.env.ANDROID_HOME;
      else process.env.ANDROID_HOME = previousAndroidHome;
      if (previousAndroidSdkRoot === undefined) delete process.env.ANDROID_SDK_ROOT;
      else process.env.ANDROID_SDK_ROOT = previousAndroidSdkRoot;
      if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previousLocalAppData;
      if (previousConfiguredPath === undefined) delete process.env.AGLIT_ANDROID_ADB_PATH;
      else process.env.AGLIT_ANDROID_ADB_PATH = previousConfiguredPath;
    }
  });

  it('sends ADB through an explicit host bridge when local USB is on the Tart host', async () => {
    const previousHost = process.env.AGLIT_ANDROID_ADB_HOST;
    process.env.AGLIT_ANDROID_ADB_HOST = '192.168.64.1:5037';
    const runExecutable = jest
      .spyOn(AndroidTool.prototype as any, 'runExecutable')
      .mockResolvedValue(
        bufferResult('List of devices attached\nPIXEL-SERIAL device model:Pixel_9\n')
      );

    try {
      const result = await new AndroidTool().execute({ action: 'list' });
      expect(result.isError).toBe(false);
      expect(runExecutable).toHaveBeenCalledWith(
        expect.any(String),
        ['-H', '192.168.64.1', '-P', '5037', 'devices', '-l'],
        expect.any(Object)
      );
    } finally {
      if (previousHost === undefined) delete process.env.AGLIT_ANDROID_ADB_HOST;
      else process.env.AGLIT_ANDROID_ADB_HOST = previousHost;
    }
  });

  it('uses a long key event for duration-aware hardware presses', async () => {
    const runAdb = jest
      .spyOn(AndroidTool.prototype as any, 'runAdb')
      .mockResolvedValueOnce(
        bufferResult('List of devices attached\nphone-1 device model:Pixel_9 transport_id:1\n')
      )
      .mockResolvedValueOnce(bufferResult(''));

    const result = await new AndroidTool().execute({
      action: 'press',
      serial: 'phone-1',
      button: 'power',
      duration: 0.8,
    });

    expect(result.isError).toBe(false);
    expect(runAdb).toHaveBeenLastCalledWith([
      '-s',
      'phone-1',
      'shell',
      'input',
      'keyevent',
      '--longpress',
      '26',
    ]);
  });

  it('rejects a third concurrent Android stream before launching scrcpy', async () => {
    const activeStream = { exitCode: null, killed: false };
    ((AndroidTool as any).streams as Map<string, unknown>).set('phone-1', activeStream);
    ((AndroidTool as any).streams as Map<string, unknown>).set('phone-2', activeStream);
    const runAdb = jest
      .spyOn(AndroidTool.prototype as any, 'runAdb')
      .mockResolvedValueOnce(
        bufferResult('List of devices attached\nphone-3 device model:Pixel_9 transport_id:3\n')
      );

    const result = await new AndroidTool().execute({ action: 'stream', serial: 'phone-3' });

    expect(result.isError).toBe(true);
    expect((result.content as Array<Record<string, unknown>>)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('stream limit reached (2)'),
    });
    expect(runAdb).toHaveBeenCalledTimes(1);
  });
});
