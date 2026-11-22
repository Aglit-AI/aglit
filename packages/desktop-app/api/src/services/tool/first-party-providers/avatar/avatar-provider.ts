import { FileStorageManager } from '../../../core/file-storage-manager';
import { getToolSchema, defaultStorybookForEmployee, type AgentConfig, type CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import type { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import { type ProviderTool, type ToolExecutionContext, deriveProviderMetadata } from '../../tool-provider-types';
import { PathManager } from '../../../../utils/path-manager';
import { runAvatarAction } from '@aglit-ai/runtime-api/node/avatar/avatar-state';
import { resolveAvatarChatSessionId } from './avatar-session-scope';
import { publishDeviceChange } from '../../../core/device-change-bus';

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
      const sessionId = await resolveAvatarChatSessionId(this.storage, context.employeeId, context.sessionId);
      const result = await runAvatarAction(args, { employeeId: context.employeeId, sessionId, userData: PathManager.getUserDataPath(), signal: context.abortSignal, defaults });
      // Viewers re-read on this notice instead of polling, so a short expression is seen at once.
      if (args.action !== 'get') publishDeviceChange('storybook');
      return { content: [{ type: 'text', text: JSON.stringify(result) }], _meta: { result } };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Avatar action failed.';
      return { isError: true, content: [{ type: 'text', text: message }], _meta: { result: { success: false, error: message } } };
    }
  }
}
