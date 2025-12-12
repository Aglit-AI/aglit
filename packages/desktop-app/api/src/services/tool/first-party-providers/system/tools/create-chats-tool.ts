import * as fs from 'fs';
import * as path from 'path';

import { AgentConfig, CallToolResult, Provider } from '@aglit-ai/types';

import { container } from 'tsyringe';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SessionManager } from '../../../../core/session-manager';
import { ChatOrchestratorService } from '../../../../chat/chat-orchestrator-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { AttachmentArg, ChatInvocationTool, ProcessedAttachment } from './chat-tool-base';
import { inferMimeTypeFromPath } from '../../file/file-tool-service';
import { SystemSettingsService } from '../../../../system-settings-service';

interface SingleChatSpec {
  initial_text: string;
  attachments?: AttachmentArg[];
  agent_id?: string;
  provider?: string;
  context?: string;
  image_attachment?: {
    path: string;
    mime_type?: string;
  };
  session_id?: string;
}

interface CreateChatsArgs {
  chats: SingleChatSpec[];
}

export class CreateChatsTool extends ChatInvocationTool {
  constructor(
    agentService: AgentManagementService,
    sessionManager: SessionManager,
    sessionOrchestrator: ChatOrchestratorService
  ) {
    super(agentService, sessionManager, sessionOrchestrator);
  }

  get id(): string {
    return 'p1_system_create_chats';
  }

  get name(): string {
    return 'p1_system_create_chats';
  }

  get description(): string {
    return 'Start multiple chat sessions concurrently. Provide an array of chat specs (initial requests, attachments, and optional overrides) and the tool waits until every session has completed the first response.';
  }

  get shortDescription(): string {
    return 'Start multiple chats in parallel';
  }

  get categories(): string[] {
    return ['System', 'Chat'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        chats: {
          type: 'array',
          description: 'List of chat creation requests that should run in parallel.',
          items: {
            type: 'object',
            properties: {
              initial_text: {
                type: 'string',
                description: 'Initial instruction or user request for the chat.',
              },
              attachments: {
                type: 'array',
                description:
                  'Optional ≤100KB attachments embedded in the opening prompt for each chat.',
                items: {
                  type: 'object',
                  properties: {
                    path: { type: 'string' },
                    label: { type: 'string' },
                    mimeType: { type: 'string' },
                  },
                  required: ['path'],
                },
              },
              agent_id: {
                type: 'string',
                description: 'Agent ID to use for this chat (defaults to current context agent).',
              },
              provider: {
                type: 'string',
                enum: ['claude', 'codex'],
                description: 'Optional provider override for this chat.',
              },
              context: {
                type: 'string',
                description: 'Optional hidden session context injected into the system prompt.',
              },
              image_attachment: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  mime_type: { type: 'string' },
                },
                required: ['path'],
              },
              session_id: {
                type: 'string',
                description: 'Optional session ID to reuse instead of generating a new one.',
              },
            },
            required: ['initial_text'],
          },
          minItems: 1,
        },
      },
      required: ['chats'],
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const normalized = args as CreateChatsArgs;
    const specs = Array.isArray(normalized.chats) ? normalized.chats : [];
    if (specs.length === 0) {
      return this.createErrorResult('Provide at least one chat in the "chats" array.');
    }

    const executions = await Promise.all(specs.map(spec => this.runChat(spec, context)));

    const messageLines = [
      `Started ${executions.length} chats in parallel.`,
      ...executions.map(
        result =>
          `• [${result.agentId}] ${result.sessionId} via ${result.provider} (${result.summary})`
      ),
    ];

    return {
      content: [
        {
          type: 'text',
          text: messageLines.join('\n'),
        },
      ],
      isError: false,
      _meta: {
        results: executions,
      },
    };
  }

  private async runChat(
    spec: SingleChatSpec,
    context?: ToolExecutionContext
  ): Promise<{ agentId: string; sessionId: string; provider: Provider; summary: string }> {
    const initialText = typeof spec.initial_text === 'string' ? spec.initial_text.trim() : '';
    if (!initialText) {
      throw new Error('initial_text must be a non-empty string per chat spec.');
    }

    const agentId = this.resolveAgentId(spec.agent_id, context);
    if (!agentId) {
      throw new Error('Agent ID is required for each chat.');
    }

    const agentConfig = await this.agentService.getAgent(agentId);
    if (!agentConfig) {
      throw new Error(`Agent '${agentId}' is not registered.`);
    }

    const provider =
      (spec.provider as Provider | undefined) ||
      (agentConfig.providerSettings?.chatProvider as Provider | undefined);
    if (!provider) {
      throw new Error('No chat provider configured. Please set a chat provider first.');
    }

    const sessionContextValue = typeof spec.context === 'string' ? spec.context.trim() : '';
    const normalizedSessionContext = sessionContextValue.length > 0 ? sessionContextValue : null;

    const existingSessionId = this.resolveSessionId(spec.session_id, context);
    const { sessionId, sessionPath } = existingSessionId
      ? {
          sessionId: existingSessionId,
          sessionPath: this.ensureSessionDirectory(agentId, existingSessionId),
        }
      : await this.createNewSession(agentId, agentConfig);

    const visionDefaults = await this.resolveVisionDefaults(provider, agentConfig);
    await this.persistSessionContext(
      sessionPath,
      provider,
      agentConfig.providerSettings?.chatModel ?? null,
      normalizedSessionContext,
      visionDefaults.visionProvider,
      visionDefaults.visionModel
    );

    const attachments = await this.processAttachments(spec.attachments, sessionPath);
    const prompt = this.buildPrompt(initialText, attachments, normalizedSessionContext);

    let imageAttachment: { path: string; mimeType: string } | undefined;
    if (spec.image_attachment?.path) {
      const imagePath = spec.image_attachment.path;
      const mimeType =
        spec.image_attachment.mime_type ||
        inferMimeTypeFromPath(imagePath) ||
        'application/octet-stream';
      imageAttachment = { path: imagePath, mimeType };
    }

    const attachmentMetadata = this.buildAttachmentMetadata(attachments);
    this.appendConversationEntry(sessionPath, {
      role: 'user',
      content: initialText,
      metadata: {
        provider,
        source: this.id,
        attachments: attachmentMetadata,
        imageAttachment: imageAttachment
          ? { path: imageAttachment.path, mimeType: imageAttachment.mimeType }
          : undefined,
      },
    });

    const answer = await this.invokeProvider({
      provider,
      agentId,
      sessionId,
      sessionPath,
      prompt,
      agentConfig,
      imageAttachment,
    });

    this.appendConversationEntry(sessionPath, {
      role: 'assistant',
      content: answer,
      metadata: {
        provider,
        source: this.id,
      },
    });

    const summary = this.buildSummary(
      agentId,
      sessionId,
      sessionPath,
      initialText,
      answer,
      attachments
    );
    return {
      agentId,
      sessionId,
      provider,
      summary,
    };
  }

  private async resolveVisionDefaults(
    provider: Provider,
    agentConfig: AgentConfig
  ): Promise<{ visionProvider: Provider | null; visionModel: string | null }> {
    try {
      const settings = await container.resolve(SystemSettingsService).getSettings();
      const visionProvider =
        typeof settings.providerSettings?.visionProvider === 'string'
          ? settings.providerSettings.visionProvider
          : undefined;
      const visionModel =
        typeof settings.providerSettings?.visionModel === 'string'
          ? settings.providerSettings.visionModel
          : undefined;

      return {
        visionProvider: visionProvider ?? provider,
        visionModel:
          visionModel ??
          (agentConfig.providerSettings?.chatModel ?? settings.providerSettings?.chatModel ?? null),
      };
    } catch {
      return {
        visionProvider: provider,
        visionModel: agentConfig.providerSettings?.chatModel ?? null,
      };
    }
  }

  private async createNewSession(agentId: string, agentConfig: AgentConfig) {
    const newSessionId = this.generateSessionId();
    const newSessionPath = this.ensureSessionDirectory(agentId, newSessionId);
    const chatProvider = agentConfig.providerSettings?.chatProvider as Provider | undefined;
    if (!chatProvider) {
      throw new Error('No chat provider configured for agent');
    }
    const visionProvider =
      agentConfig.providerSettings?.visionProvider ??
      agentConfig.providerSettings?.chatProvider ??
      chatProvider;
    const visionModel =
      agentConfig.providerSettings?.visionModel ?? agentConfig.providerSettings?.chatModel ?? null;
    await this.persistSessionContext(
      newSessionPath,
      chatProvider,
      agentConfig.providerSettings?.chatModel ?? null,
      null,
      visionProvider,
      visionModel
    );
    return { sessionId: newSessionId, sessionPath: newSessionPath };
  }

  private async persistSessionContext(
    sessionPath: string,
    provider: string,
    model: string | null,
    context: string | null,
    visionProvider?: Provider | null,
    visionModel?: string | null
  ) {
    const configPath = path.join(sessionPath, 'session-config.json');
    const payload = {
      providerSettings: {
        chatProvider: provider,
        chatModel: model ?? null,
        visionProvider: visionProvider ?? null,
        visionModel: visionModel ?? null,
      },
      context,
      updatedAt: new Date().toISOString(),
    };

    try {
      await fs.promises.writeFile(configPath, JSON.stringify(payload, null, 2), 'utf-8');
    } catch (error) {
      console.warn('⚠️ [CreateChatsTool] Failed to persist session context:', error);
    }
  }

  private buildPrompt(
    initialText: string,
    attachments: ProcessedAttachment[],
    sessionContext: string | null
  ): string {
    const sections = [
      'You are being invoked via `p1_system_create_chats`. Answer the request below using the embedded attachments as context.',
    ];
    if (sessionContext) {
      sections.push(`Session context:\n${sessionContext}`);
    }
    sections.push(`User Request:\n${initialText.trim()}`);

    const attachmentBlocks = this.buildAttachmentSection(attachments);
    if (attachmentBlocks.length > 0) {
      sections.push(...attachmentBlocks);
    }

    sections.push(
      'Respond with the best possible answer referencing the attachments when helpful.'
    );
    return sections.join('\n\n');
  }

  private buildSummary(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    initialText: string,
    answer: string,
    attachments: ProcessedAttachment[]
  ): string {
    const lines = [
      `📨 Chat for agent ${agentId}`,
      `Session: ${sessionId}`,
      `Working directory: ${sessionPath}`,
      '',
      `**Initial request**`,
      initialText,
      '',
      '**Assistant response**',
      answer,
    ];

    if (attachments.length > 0) {
      lines.push('', '**Attachments**');
      attachments.forEach(att => {
        lines.push(`- ${att.label} (${att.sizeLabel}${att.mimeType ? `, ${att.mimeType}` : ''})`);
      });
    }
    return lines.join('\n');
  }
}
