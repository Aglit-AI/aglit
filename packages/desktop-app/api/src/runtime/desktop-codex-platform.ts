import { usesCustomerDevelopmentCodexAccount, removeDevelopmentCodexProxyEnvironment } from '../services/provider/customer-development-codex-account';
import { createCodexNativeGuard, codexNativeGuardManifest } from '../services/provider/codex-native-hooks';
import { CODEX_MCP_ONLY_GUARD } from '../services/provider/adapters/codex-mcp-only-guard';
import { PathManager } from '../utils/path-manager';
import { prepareCodexBrowserAuthRelay, prepareCodexBrowserLocalRuntime } from '../services/core/browser/codex-browser-auth-relay';
import { resolveCustomerNativeBrowserClient, assertCustomerNativeBrowserSession } from '../services/core/browser/customer-native-browser-client';
import { resolveCustomerGuestNativePluginAssets } from '../services/core/browser/customer-native-plugin-assets';
import { ensureNativeBrowserExtension } from '../services/core/browser/native-browser-extension-setup';
import {
  refreshCodexAgentSkills,
} from '../services/skills/skills-service';

import { resolveProviderPlanInfo } from '../services/provider/provider-plan-status';
import { normalizeCodexCompatibleModel } from '../services/provider/codex-model-compat';
import {
  buildCodexNativeSearchGuardSource,
  CODEX_NATIVE_SEARCH_HOOK_FILENAME,
  resolveCodexNativeSearchBinary,
} from '../services/provider/adapters/codex-native-search';
import { getCodexNativeControlService, nativeControlContext } from '../services/provider/adapters/codex-native-control-mirror';
import {
  recordDelegatedRepairProviderEvent,
  recordDelegatedRepairQuotaFailure,
} from '../services/task/delegated-repair-monitor';

import { createCodexSystemAdapter } from '@aglit-ai/runtime-api/provider/codex-node-adapter';
import { observeCodexLifecycleHook, writeCodexLifecycleHook } from '../services/provider/codex-native-lifecycle-hooks';

/** Desktop capabilities only. Provider preparation and invocation live in runtime-api. */
export const DesktopCodexAdapter = createCodexSystemAdapter({
  usesCustomerDevelopmentCodexAccount,
  removeDevelopmentCodexProxyEnvironment,
  createCodexNativeGuard,
  codexNativeGuardManifest,
  CODEX_MCP_ONLY_GUARD,
  PathManager,
  prepareCodexBrowserAuthRelay,
  prepareCodexBrowserLocalRuntime,
  resolveCustomerNativeBrowserClient,
  assertCustomerNativeBrowserSession,
  resolveCustomerGuestNativePluginAssets,
  ensureNativeBrowserExtension,
  refreshCodexAgentSkills,
  resolveProviderPlanInfo,
  normalizeCodexCompatibleModel,
  buildCodexNativeSearchGuardSource,
  CODEX_NATIVE_SEARCH_HOOK_FILENAME,
  resolveCodexNativeSearchBinary,
  recordDelegatedRepairProviderEvent,
  recordDelegatedRepairQuotaFailure,
  observeCodexLifecycleHook,
  completeNativeFinal: async (context, item) => {
    if (context.runtimeState.nativeReplyEffectsEnabled !== true) return;
    const { completeNativeCodexResponse } = await import('../services/tool/first-party-providers/system/native-codex-response-completion');
    return completeNativeCodexResponse({ employeeId: context.employeeId, sessionId: context.sessionId, ...item });
  },
  writeCodexLifecycleHook,
  flushNativeControl: context => getCodexNativeControlService().flush(nativeControlContext(context)),
});
export type DesktopCodexAdapter = InstanceType<typeof DesktopCodexAdapter>;
