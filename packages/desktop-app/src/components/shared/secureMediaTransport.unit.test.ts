/** @jest-environment jsdom */
import { fetchDeviceScopedMedia } from './secureMediaTransport';
import { requestScopedRemoteRaw } from '../../api/scoped-remote-request';
jest.mock('../../api/scoped-remote-request', () => ({ requestScopedRemoteRaw: jest.fn() }));

it('reads selected-employee proof without inheriting a running chat generation', async () => {
  const response = { ok: true, status: 200 } as Response;
  (requestScopedRemoteRaw as jest.Mock).mockResolvedValue(response);
  const path = '/remote-access/api/session-assets/aglit-mike-agent/standup/proof.png?deviceId=mike';
  expect(await fetchDeviceScopedMedia(path, 'mike', {})).toBe(response);
  expect(requestScopedRemoteRaw).toHaveBeenCalledWith({ deviceId: 'mike' }, path,
    { headers: {}, signal: undefined });
});

it('leaves selected-employee live streams on their existing transport', async () => {
  expect(await fetchDeviceScopedMedia('/remote-access/api/live-stream/stream/frame?deviceId=mike', 'mike', {}))
    .toBeNull();
});
