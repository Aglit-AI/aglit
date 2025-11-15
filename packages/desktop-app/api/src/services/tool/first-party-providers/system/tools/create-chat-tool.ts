import { CallToolResult, AgentConfig } from '@aglit-ai/types';

import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SessionManager } from '../../../../core/session-manager';
import { SessionOrchestratorService } from '../../../../session/session-orchestrator-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { AttachmentArg, ChatInvocationTool, ProcessedAttachment } from './chat-tool-base';
import { inferMimeTypeFromPath } from '../../terminal/tools/file-tool-utils';

interface CreateChatArgs {
  initial_text: string;
  attachments?: AttachmentArg[];
  image_attachment?: {
    path: string;
    mime_type?: string;
  };
  agent_id?: string;
  provider?: string;
}

export class CreateChatTool extends ChatInvocationTool {
  constructor(
    agentService: AgentManagementService,
    sessionManager: SessionManager,
    sessionOrchestrator: SessionOrchestratorService
  ) {
    super(agentService, sessionManager, sessionOrchestrator);
  }

  get id(): string {
    return '1p_system_create_chat';
  }

  get description(): string {
    return 'Start a fresh chat session (using the current agent/provider) with an initial user message and optional attachments. Attachments are fully embedded in the first prompt, so keep each file under 100KB—larger files should be split or summarized before calling this tool.';
  }

  get shortDescription(): string {
    return 'Start sub-chat with attachments';
  }

  get categories(): string[] {
    return ['System', 'Chat'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        initial_text: {
          type: 'string',
          description: 'User request or instructions that should seed the new chat session.',
        },
        attachments: {
          type: 'array',
          description:
            'Optional attachments (≤100KB each) embedded directly in the opening prompt.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Absolute or session-relative file path.' },
              label: { type: 'string', description: 'Friendly label displayed to the model.' },
              mimeType: {
                type: 'string',
                description: 'Optional MIME type override (auto-detected when omitted).',
              },
            },
            required: ['path'],
          },
        },
        agent_id: {
          type: 'string',
          description: 'Override agent ID (defaults to the active agent in context).',
        },
        image_attachment: {
          type: 'object',
          description:
            'Optional image attachment to send with the initial message (uses provider-native vision APIs).',
          properties: {
            path: {
              type: 'string',
              description: 'Absolute or session-relative path to the image file.',
            },
            mime_type: {
              type: 'string',
              description:
                'Optional MIME type (auto-detected if omitted). Examples: image/png, image/jpeg',
            },
          },
          required: ['path'],
        },
        provider: {
          type: 'string',
          enum: ['claude', 'codex'],
          description: "Optional provider override. Defaults to the agent's configured provider.",
        },
      },
      required: ['initial_text'],
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const normalizedArgs = args as Partial<CreateChatArgs>;
    const initialText =
      typeof normalizedArgs.initial_text === 'string' ? normalizedArgs.initial_text.trim() : '';
    if (!initialText) {
      return this.createErrorResult('initial_text must be a non-empty string.');
    }

    const agentId = this.resolveAgentId(normalizedArgs.agent_id, context);
    if (!agentId) {
      return this.createErrorResult('Agent ID is required to create a chat session.');
    }

    const agentConfig = await this.agentService.getAgent(agentId);
    if (!agentConfig) {
      return this.createErrorResult(`Agent '${agentId}' is not registered.`);
    }

    const provider =
      (normalizedArgs.provider as 'claude' | 'codex' | undefined) ||
      ((agentConfig.provider as 'claude' | 'codex' | undefined) ?? 'claude');

    const existingSessionId = this.resolveSessionId(args.session_id, context);
    const { sessionId, sessionPath } = existingSessionId
      ? {
          sessionId: existingSessionId,
          sessionPath: this.ensureSessionDirectory(agentId, existingSessionId),
        }
      : await this.createNewSession(agentId, agentConfig);

    const attachments = await this.processAttachments(normalizedArgs.attachments, sessionPath);
    const prompt = this.buildPrompt(initialText, attachments);

    // Process image attachment if provided
    let imageAttachment: { path: string; mimeType: string } | undefined;
    if (normalizedArgs.image_attachment?.path) {
      const imagePath = normalizedArgs.image_attachment.path;
      const mimeType =
        normalizedArgs.image_attachment.mime_type ||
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
      content: [{ type: 'text', text: summary }],
      isError: false,
      _meta: {
        agentId,
        sessionId,
        provider,
        attachmentCount: attachments.length,
      },
    };
  }

  private async createNewSession(agentId: string, agentConfig: AgentConfig) {
    const sessionId = this.generateSessionId();
    const sessionPath = await this.sessionManager.initializeSession({
      agentId,
      sessionId,
      agentName: agentConfig.name,
      agentDescription: agentConfig.description,
      tools: agentConfig.toolIds ?? [],
    });
    return { sessionId, sessionPath };
  }

  private buildPrompt(initialText: string, attachments: ProcessedAttachment[]): string {
    const sections = [
      'You are being invoked via `1p_system_create_chat`. Answer the request below using the embedded attachments as context.',
      `User Request:\n${initialText.trim()}`,
    ];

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
      `📨 **Chat created for agent ${agentId}**`,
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
