import { CallToolResult } from '@aglit-ai/types';

import { RemoteAccessService } from '../../../remote/remote-access-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';

export abstract class BaseChatBuilderTool extends BaseTool {
  protected remoteAccessService?: RemoteAccessService;

  setDependencies(remoteAccessService?: RemoteAccessService): void {
    this.remoteAccessService = remoteAccessService;
  }

  protected requireRemoteAccessService(): RemoteAccessService {
    if (!this.remoteAccessService) {
      throw new Error('Remote access service is not available');
    }
    return this.remoteAccessService;
  }

  abstract execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult>;
}
