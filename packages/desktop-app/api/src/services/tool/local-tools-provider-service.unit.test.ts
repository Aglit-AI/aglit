import { buildActionToolSearchPaths } from './local-tools-provider-service';

describe('buildActionToolSearchPaths', () => {
  const sourcePaths = ['/src/tools'];
  const editableDistPaths = ['/userdata/action-tools/tools'];
  const distPaths = ['/resources/action-tools/tools'];

  it('prefers packaged dist roots over editable overlays in normal runtime mode', () => {
    expect(
      buildActionToolSearchPaths({
        sourcePaths,
        editableDistPaths,
        distPaths,
        preferEditableRoots: false,
        preferTypeScriptEntry: false,
        shouldPrioritizeSourceRoots: false,
      })
    ).toEqual(['/resources/action-tools/tools', '/userdata/action-tools/tools']);
  });

  it('keeps editable overlays first when explicitly preferred', () => {
    expect(
      buildActionToolSearchPaths({
        sourcePaths,
        editableDistPaths,
        distPaths,
        preferEditableRoots: true,
        preferTypeScriptEntry: false,
        shouldPrioritizeSourceRoots: false,
      })
    ).toEqual(['/userdata/action-tools/tools', '/src/tools', '/resources/action-tools/tools']);
  });

  it('keeps source roots first when TypeScript entry preference is enabled', () => {
    expect(
      buildActionToolSearchPaths({
        sourcePaths,
        editableDistPaths,
        distPaths,
        preferEditableRoots: false,
        preferTypeScriptEntry: true,
        shouldPrioritizeSourceRoots: false,
      })
    ).toEqual(['/src/tools', '/resources/action-tools/tools', '/userdata/action-tools/tools']);
  });

  it('keeps source roots first when runtime can execute source tools directly', () => {
    expect(
      buildActionToolSearchPaths({
        sourcePaths,
        editableDistPaths,
        distPaths,
        preferEditableRoots: false,
        preferTypeScriptEntry: false,
        shouldPrioritizeSourceRoots: true,
      })
    ).toEqual(['/src/tools', '/userdata/action-tools/tools', '/resources/action-tools/tools']);
  });
});
