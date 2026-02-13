import { requireBiometricToolApproval } from './biometric-approval';

const mockCanPromptTouchID = jest.fn();
const mockPromptTouchID = jest.fn();
const mockFetch = jest.fn();

jest.mock('electron', () => ({
  systemPreferences: {
    canPromptTouchID: (...args: unknown[]) => mockCanPromptTouchID(...args),
    promptTouchID: (...args: unknown[]) => mockPromptTouchID(...args),
  },
}));

jest.mock('../../../../../utils/fetch', () => ({
  getFetch: jest.fn(async () => mockFetch),
}));

const originalNodeEnv = process.env.NODE_ENV;
const originalSkipTouchId = process.env.AGLIT_SKIP_TOUCH_ID;
const originalPlatform = process.platform;

const setPlatform = (value: string) => {
  Object.defineProperty(process, 'platform', {
    value,
  });
};

describe('requireBiometricToolApproval', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'production';
    process.env.AGLIT_SKIP_TOUCH_ID = '';
    setPlatform('darwin');
    mockCanPromptTouchID.mockReset();
    mockPromptTouchID.mockReset();
    mockFetch.mockReset();
  });

  afterAll(() => {
    process.env.NODE_ENV = originalNodeEnv;
    process.env.AGLIT_SKIP_TOUCH_ID = originalSkipTouchId;
    setPlatform(originalPlatform);
  });

  it('returns success when biometric approvals are disabled', async () => {
    const result = await requireBiometricToolApproval({
      cacheKey: 'session-1',
      reason: 'Approve tool',
      systemSettingsService: {
        isBiometricToolApprovalEnabled: jest.fn().mockResolvedValue(false),
      } as any,
    });

    expect(result.success).toBe(true);
    expect(mockPromptTouchID).not.toHaveBeenCalled();
  });

  it('uses Electron Touch ID prompt on macOS', async () => {
    mockCanPromptTouchID.mockReturnValue(true);
    mockPromptTouchID.mockResolvedValue(undefined);

    const result = await requireBiometricToolApproval({
      cacheKey: 'session-2',
      reason: 'Approve tool',
      cacheTtlMs: 0,
    });

    expect(result.success).toBe(true);
    expect(mockPromptTouchID).toHaveBeenCalledWith('Approve tool');
  });

  it('falls back to bridge prompt when direct prompt is unavailable', async () => {
    mockCanPromptTouchID.mockReturnValue(false);
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });

    const result = await requireBiometricToolApproval({
      cacheKey: 'session-3',
      reason: 'Approve tool',
      cacheTtlMs: 0,
    });

    expect(result.success).toBe(true);
    expect(mockFetch).toHaveBeenCalled();
  });

  it('returns an error when all prompt paths fail', async () => {
    mockCanPromptTouchID.mockReturnValue(false);
    mockFetch.mockResolvedValue({
      ok: false,
      json: async () => ({ success: false }),
    });

    const result = await requireBiometricToolApproval({
      cacheKey: 'session-4',
      reason: 'Approve tool',
      cacheTtlMs: 0,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Touch ID');
  });
});
