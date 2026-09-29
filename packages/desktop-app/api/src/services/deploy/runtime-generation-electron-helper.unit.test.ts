import { isGenerationElectronHelperCommand } from './runtime-generation-electron-helper';

describe('retired generation Electron helper ownership', () => {
  const retiredProfile =
    'C:\\Users\\User\\AppData\\Roaming\\Aglit AI\\deploy\\electron-profiles\\gen-old-recovery';
  const activeProfile =
    'C:\\Users\\User\\AppData\\Roaming\\Aglit AI\\deploy\\electron-profiles\\gen-current-recovery';
  const renderer = (profile: string) =>
    `"C:\\Users\\User\\Apps\\Aglit AI Prod\\Aglit AI.exe" --type=renderer --user-data-dir="${profile}" --renderer-client-id=7`;

  it('selects the retired renderer without selecting the active generation or supervisor', () => {
    expect(isGenerationElectronHelperCommand(renderer(retiredProfile), retiredProfile)).toBe(true);
    expect(isGenerationElectronHelperCommand(renderer(activeProfile), retiredProfile)).toBe(false);
    expect(
      isGenerationElectronHelperCommand(
        `"C:\\Users\\User\\Apps\\Aglit AI Prod\\Aglit AI.exe" --aglit-runtime-supervisor --user-data-dir="${retiredProfile}"`,
        retiredProfile
      )
    ).toBe(false);
    expect(
      isGenerationElectronHelperCommand(
        `"C:\\Users\\User\\Apps\\Aglit AI Prod\\node.exe" script.js --type=renderer --user-data-dir="${retiredProfile}"`,
        retiredProfile
      )
    ).toBe(false);
  });

  it('selects other Chromium helpers from that profile and requires an exact path', () => {
    const gpu = renderer(retiredProfile).replace('--type=renderer', '--type=gpu-process');
    expect(isGenerationElectronHelperCommand(gpu, retiredProfile)).toBe(true);
    expect(isGenerationElectronHelperCommand(gpu, `${retiredProfile}-older`)).toBe(false);
    expect(isGenerationElectronHelperCommand(gpu, activeProfile)).toBe(false);
  });
});
