import {
  getRegisteredDeviceFrameSize,
  recordRegisteredDeviceFrameSize,
} from './registered-device-geometry';

const connection = {
  transport: 'ios_bridge' as const,
  bridgeUrl: 'http://bridge',
  udid: 'udid-1',
};

it('keeps last live geometry after a brief video pause', () => {
  const now = 1_700_000_000_000;
  const spy = jest.spyOn(Date, 'now').mockReturnValue(now);
  recordRegisteredDeviceFrameSize('phone-1', connection, { width: 1180, height: 2556 });
  spy.mockReturnValue(now + 60_000);
  expect(getRegisteredDeviceFrameSize('phone-1', connection)).toEqual({
    width: 1180,
    height: 2556,
  });
  spy.mockRestore();
});
