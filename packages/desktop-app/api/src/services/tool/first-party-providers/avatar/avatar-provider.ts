import { FileStorageManager } from '../../../core/file-storage-manager';
import { getToolSchema, defaultStorybookForEmployee, type AgentConfig, type CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import type { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import { type ProviderTool, type ToolExecutionContext, deriveProviderMetadata } from '../../tool-provider-types';
import { PathManager } from '../../../../utils/path-manager';
import { runAvatarAction } from '@aglit-ai/runtime-api/node/avatar/avatar-state';
import { resolveNativeChatPresentationScope } from '../../../provider/codex-session-history';

@singleton()
export class AvatarProvider implements FirstPartyToolProvider {
  constructor(@inject(FileStorageManager) private readonly storage: FileStorageManager) {}
  name = 'avatar';
  requiresAuth = false;
  getTools(): ProviderTool[] {
    const schema = getToolSchema('p1_avatar');
    if (!schema) throw Error('Avatar tool contracts have not been generated.');
    const { providerType, providerName } = deriveProviderMetadata('p1_avatar');
    return [{ id: 'p1_avatar', name: 'p1_avatar', displayName: schema.displayName ?? 'Avatar', description: schema.description, shortDescription: 'Customize this chat’s live storybook avatar.', categories: ['System', 'Avatar', 'Voice'], providerId: providerType, providerType, providerName, requiresAuth: false, isReadOnly: ['get'], inputSchema: schema.inputSchema as any, outputSchema: schema.outputSchema as any }];
  }
  async executeTool(toolName: string, args: Record<string, unknown>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      if (toolName !== 'p1_avatar' || !context?.employeeId || !context.sessionId) throw Error('An authenticated agent and existing chat session are required.');
      if (context.persistExecution === false && args.action !== 'get') throw Error('Read-only hydration cannot change an avatar.');
      const profiles = await this.storage.get<AgentConfig[]>('agents', 'list');
      const employee = profiles?.find(profile => profile.id === context.employeeId);
      const defaults = defaultStorybookForEmployee(employee?.name, employee?.providerSettings?.voiceGender);
      const presentation = await resolveNativeChatPresentationScope(this.storage, context.employeeId, context.sessionId);
      const scope = { employeeId: context.employeeId, sessionId: presentation.sessionId, userData: PathManager.getUserDataPath(), signal: context.abortSignal, defaults };
      const current = await runAvatarAction({ action: 'get' }, scope).catch(async error => {
        // A selected native thread may not have a materialized presentation folder yet.
        if (error?.code !== 'ENOENT' || !presentation.legacySessionId) throw error;
        scope.sessionId = presentation.legacySessionId;
        return runAvatarAction({ action: 'get' }, scope);
      });
      // Preserve older customizations; both selectors must choose the same saved state.
      if (!current.configured && presentation.legacySessionId && presentation.legacySessionId !== scope.sessionId) {
        const legacy = await runAvatarAction({ action: 'get' }, { ...scope, sessionId: presentation.legacySessionId });
        if (legacy.configured) scope.sessionId = presentation.legacySessionId;
      }
      const result = await runAvatarAction(args, scope);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], _meta: { result } };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Avatar action failed.';
      return { isError: true, content: [{ type: 'text', text: message }], _meta: { result: { success: false, error: message } } };
    }
  }
}
