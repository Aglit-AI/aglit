/// <reference types="jest" />

import { container } from 'tsyringe';
import { UserInformationService } from './user-information-service';

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn(),
  },
  inject: () => () => {},
  singleton: () => (target: unknown) => target,
}));

describe('UserInformationService.getDefaultProvider', () => {
  const mockResolve = container.resolve as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('falls back to aglit when no system chat provider is set', async () => {
    mockResolve.mockReturnValue({
      getSettings: jest.fn().mockResolvedValue({
        providerSettings: {},
      }),
    });

    const service = new UserInformationService({} as any);

    await expect(service.getDefaultProvider()).resolves.toBe('aglit');
  });

  it('preserves an explicit system provider choice', async () => {
    mockResolve.mockReturnValue({
      getSettings: jest.fn().mockResolvedValue({
        providerSettings: {
          chatProvider: 'codex',
        },
      }),
    });

    const service = new UserInformationService({} as any);

    await expect(service.getDefaultProvider()).resolves.toBe('codex');
  });
});
