// These imports are required by mobile's runtime module. The room exposes no native operations.
export const NativeModules = Object.freeze({});
export const applicationId = null;
export { DEFAULT_AGENT_EXAMPLE_PHRASES } from '../../../packages/types/src/example-phrase-filterer';
function unsupported(): never { throw Error('Device access is unavailable in a browser room'); }
export {
  unsupported as browseNativeProjectDirectory, unsupported as describeMobileSshAccess,
  unsupported as mobileAccountServerController, unsupported as readMobileLocalAccountId,
  unsupported as readMobileModelSelection, unsupported as isPipelineDeviceId,
  unsupported as getToolSchema, unsupported as normalizeProviderReasoningEffort,
};
