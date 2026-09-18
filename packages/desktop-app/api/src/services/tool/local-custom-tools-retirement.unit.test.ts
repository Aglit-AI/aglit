import { LocalToolsProviderService } from './local-tools-provider-service';

describe('removed local custom execution', () => {
  it('rejects a legacy identifier before reading files or resolving dependencies', async () => {
    const result = await LocalToolsProviderService.prototype.executeTool.call(
      {} as LocalToolsProviderService,
      'local',
      'custom_web_gemini',
      {}
    );
    expect(result.isError).toBe(true);
    expect(result._meta?.code).toBe('CUSTOM_TOOLS_RETIRED');
  });
  it('rejects a stored custom record before validating or executing its script', async () => {
    const result = await LocalToolsProviderService.prototype.executeCustomToolRecord.call(
      {} as LocalToolsProviderService,
      {} as any,
      {}
    );
    expect(result.isError).toBe(true);
    expect(result._meta?.code).toBe('CUSTOM_TOOLS_RETIRED');
  });
  it('does not expose an old custom-tool cache or traverse installed tool directories', async () => {
    expect(
      await LocalToolsProviderService.prototype.getCustomTools.call({
        customToolsCache: [{ id: 'custom_web_gemini' }],
      } as any)
    ).toEqual([]);
  });
});
