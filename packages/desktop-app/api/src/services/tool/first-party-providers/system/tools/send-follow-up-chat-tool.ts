import { CallToolResult, Provider } from '@aglit-ai/types';

import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SessionManager } from '../../../../core/session-manager';
import { ChatOrchestratorService } from '../../../../chat/chat-orchestrator-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { AttachmentArg, ChatInvocationTool, ProcessedAttachment } from './chat-tool-base';
import { formatConversationHistory, loadConversationHistory } from './chat-history-service';
import { inferMimeTypeFromPath } from '../../file/file-tool-service';

interface SendFollowUpArgs {
  follow_up_text: string;
  attachments?: AttachmentArg[];
  image_attachment?: {
    path: string;
    mime_type?: string;
  };
  agent_id?: string;
  session_id?: string;
  provider?: string;
  history_limit?: number;
}

export class SendFollowUpChatTool extends ChatInvocationTool {
  constructor(
    agentService: AgentManagementService,
    sessionManager: SessionManager,
    sessionOrchestrator: ChatOrchestratorService
  ) {
    super(agentService, sessionManager, sessionOrchestrator);
  }

  get id(): string {
    return 'p1_system_send_follow_up_chat';
  }

  get description(): string {
    return 'Continue an existing chat session by sending a follow-up message. The recent conversation (with tool outputs truncated) is embedded so the model preserves context.';
  }

  get shortDescription(): string {
    return 'Send chat follow-up';
  }

  get categories(): string[] {
    return ['System', 'Chat'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        follow_up_text: {
          type: 'string',
          description: 'Follow-up request to send to the chat session.',
        },
        attachments: {
          type: 'array',
          description: 'Optional attachments (≤100KB each) to include with the follow-up.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Absolute or session-relative file path.' },
              label: { type: 'string', description: 'Friendly label for the attachment.' },
              mimeType: {
                type: 'string',
                description: 'Optional MIME type override.',
              },
            },
            required: ['path'],
          },
        },
        agent_id: {
          type: 'string',
          description: 'Agent ID for the session (defaults to active agent).',
        },
        session_id: {
          type: 'string',
          description: 'Target session ID (defaults to current session).',
        },
        image_attachment: {
          type: 'object',
          description:
            'Optional image attachment to send with the follow-up message (uses provider-native vision APIs).',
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
          description: 'Optional provider override.',
        },
        history_limit: {
          type: 'number',
          description: 'Number of prior messages to embed (default 20).',
          minimum: 1,
          maximum: 200,
        },
      },
      required: ['follow_up_text'],
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const parsed = args as Partial<SendFollowUpArgs>;
    const followUpText =
      typeof parsed.follow_up_text === 'string' ? parsed.follow_up_text.trim() : '';
    if (!followUpText) {
      return this.createErrorResult('follow_up_text must be a non-empty string.');
    }

    const agentId = this.resolveAgentId(parsed.agent_id, context);
    if (!agentId) {
      return this.createErrorResult('Agent ID is required to send a follow-up message.');
    }

    const sessionId = this.resolveSessionId(parsed.session_id, context);
    if (!sessionId) {
      return this.createErrorResult('Session ID is required to send a follow-up message.');
    }

    const agentConfig = await this.agentService.getAgent(agentId);
    if (!agentConfig) {
      return this.createErrorResult(`Agent '${agentId}' is not registered.`);
    }

    const provider =
      (parsed.provider as Provider | undefined) ||
      (agentConfig.providerSettings?.chatProvider as Provider | undefined);
    if (!provider) {
      return this.createErrorResult('No chat provider configured. Please set a chat provider first.');
    }

    const sessionPath = this.assertSessionExists(agentId, sessionId);
    const attachments = await this.processAttachments(parsed.attachments, sessionPath);
    const historyLimit =
      typeof parsed.history_limit === 'number' && Number.isFinite(parsed.history_limit)
        ? Math.min(Math.max(Math.trunc(parsed.history_limit), 1), 200)
        : 20;

    const history = loadConversationHistory({ agentId, sessionId, limit: historyLimit });
    const filteredHistory = history.filter(entry => {
      if (entry.role !== 'tool') {
        return true;
      }
      const toolName = entry.toolName?.toLowerCase();
      if (!toolName) {
        return true;
      }
      return !['p1_system_view_chat', 'p1_system_wait', 'p1_system_create_chat'].includes(toolName);
    });
    const historyBlock = formatConversationHistory(filteredHistory);
    const prompt = this.buildPrompt(historyBlock, followUpText, attachments);

    // Process image attachment if provided
    let imageAttachment: { path: string; mimeType: string } | undefined;
    if (parsed.image_attachment?.path) {
      const imagePath = parsed.image_attachment.path;
      const mimeType =
        parsed.image_attachment.mime_type ||
        inferMimeTypeFromPath(imagePath) ||
        'application/octet-stream';
      imageAttachment = { path: imagePath, mimeType };
    }

    const attachmentMetadata = this.buildAttachmentMetadata(attachments);
    this.appendConversationEntry(sessionPath, {
      role: 'user',
      content: followUpText,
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

    const summary = this.buildSummary(sessionId, followUpText, answer, attachments);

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

  private buildPrompt(
    historyBlock: string,
    followUpText: string,
    attachments: ProcessedAttachment[]
  ): string {
    const sections = [
      'You are continuing an existing chat triggered via `p1_system_send_follow_up_chat`. Use the history below to stay consistent with prior context.',
      `Conversation history (oldest → newest):\n${historyBlock}`,
      `New follow-up message:\n${followUpText.trim()}`,
    ];

    const attachmentBlocks = this.buildAttachmentSection(attachments);
    if (attachmentBlocks.length > 0) {
      sections.push(...attachmentBlocks);
    }

    sections.push(
      'Respond to the follow-up, referencing attachments and prior context where helpful.'
    );
    return sections.join('\n\n');
  }

  private buildSummary(
    sessionId: string,
    followUpText: string,
    answer: string,
    attachments: ProcessedAttachment[]
  ): string {
    const lines = [
      `📨 **Follow-up sent to session ${sessionId}**`,
      '',
      '**Follow-up request**',
      followUpText,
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
