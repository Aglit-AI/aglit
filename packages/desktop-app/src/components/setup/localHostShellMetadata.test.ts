import { rawApiCall } from '../../api/desktop-api';
import { readLocalHostShellMetadata } from './localHostShellMetadata';

jest.mock('../../api/desktop-api', () => ({ rawApiCall: jest.fn() }));
const call = rawApiCall as jest.Mock;
const metadata = () => ({
  surface: 'isolated-local-host',
  host: {
    platform: 'darwin',
    hardwareModel: 'MacBookPro18,3',
    hardwareDisplayName: 'MacBookPro18,3',
    provenance: 'native-physical-host',
  },
  owner: { id: 'live-owner', email: 'owner@example.test' },
  capabilities: {
    configuration: false,
    onDevice: false,
    guestActivation: false,
    inference: false,
    publishing: false,
  },
});
describe('local host shell metadata adapter', () => {
  beforeEach(() => call.mockReset());
  it('accepts the generated owner-bound metadata contract', async () => {
    call.mockResolvedValue(metadata());
    expect(
      await readLocalHostShellMetadata('http://127.0.0.1:53211', 'owner@example.test')
    ).toEqual(metadata());
    expect(call).toHaveBeenCalledWith({ method: 'GET', path: '/local-host-shell/metadata' });
  });
  it('does not request metadata through remote or credential-bearing URLs', async () => {
    for (const url of [
      'https://console.aglit.app',
      'http://host.example.test',
      'http://127.0.0.1/remote-access',
      'http://user:password@localhost:53211',
      'http://localhost:53211?owner=other',
    ]) {
      expect(await readLocalHostShellMetadata(url, 'owner@example.test')).toBeNull();
    }
    expect(call).not.toHaveBeenCalled();
  });
  it('rejects owner mismatch, unknown fields and any enabled capability', async () => {
    for (const value of [
      { ...metadata(), owner: { id: 'other', email: 'other@example.test' } },
      { ...metadata(), credential: 'never-project' },
      { ...metadata(), capabilities: { ...metadata().capabilities, publishing: true } },
      { ...metadata(), host: { ...metadata().host, provenance: 'claimed-host' } },
      {
        ...metadata(),
        owner: { id: 'live-owner', email: 'owner@example.test', token: 'never-project' },
      },
    ]) {
      call.mockResolvedValue(value);
      expect(
        await readLocalHostShellMetadata('http://127.0.0.1:53211', 'owner@example.test')
      ).toBeNull();
    }
  });
  it('fails closed when the runtime rejects authentication', async () => {
    call.mockRejectedValue(new Error('401'));
    expect(
      await readLocalHostShellMetadata('http://localhost:53211', 'owner@example.test')
    ).toBeNull();
  });
});
