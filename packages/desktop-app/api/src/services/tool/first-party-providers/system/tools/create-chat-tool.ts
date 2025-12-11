import * as fs from 'fs';
import * as path from 'path';

import { CallToolResult, AgentConfig, Provider } from '@aglit-ai/types';

import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SessionManager } from '../../../../core/session-manager';
import {
  ChatOrchestratorService,
  setSessionAutoApproveTools,
} from '../../../../chat/chat-orchestrator-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { AttachmentArg, ChatInvocationTool, ProcessedAttachment } from './chat-tool-base';
import { inferMimeTypeFromPath } from '../../file/file-tool-service';
import { updateSessionAgentMode } from '../../../../chat/chat-history-service';

interface CreateChatArgs {
  initial_text: string;
  attachments?: AttachmentArg[];
  image_attachment?: {
    path: string;
    mime_type?: string;
  };
  agent_id?: string;
  provider?: string;
  context?: string;
  enable_agent_mode?: boolean;
}

export class CreateChatTool extends ChatInvocationTool {
  constructor(
    agentService: AgentManagementService,
    sessionManager: SessionManager,
    sessionOrchestrator: ChatOrchestratorService
  ) {
    super(agentService, sessionManager, sessionOrchestrator);
  }

  get id(): string {
    return 'p1_system_create_chat';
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
        context: {
          type: 'string',
          description:
            'Optional session context injected into the system prompt. This is hidden from the end user but influences how the agent behaves.',
        },
        enable_agent_mode: {
          type: 'boolean',
          description:
            'When true, enables Agent Mode (auto-approve tools) for the created session so follow-up tools run without manual approval.',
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
      (normalizedArgs.provider as Provider | undefined) ||
      ((agentConfig.provider as Provider | undefined) ?? 'claude');

    const sessionContextValue =
      typeof normalizedArgs.context === 'string' ? normalizedArgs.context.trim() : '';
    const normalizedSessionContext = sessionContextValue.length > 0 ? sessionContextValue : null;

    const existingSessionId = this.resolveSessionId(args.session_id, context);
    const { sessionId, sessionPath } = existingSessionId
      ? {
          sessionId: existingSessionId,
          sessionPath: this.ensureSessionDirectory(agentId, existingSessionId),
        }
      : await this.createNewSession(agentId, agentConfig);

    if (normalizedSessionContext) {
      await this.persistSessionContext(
        sessionPath,
        provider,
        agentConfig.model ?? null,
        normalizedSessionContext
      );
    }

    if (normalizedArgs.enable_agent_mode === true) {
      await this.enableAgentMode(sessionId, sessionPath);
    }

    const attachments = await this.processAttachments(normalizedArgs.attachments, sessionPath);
    const prompt = this.buildPrompt(initialText, attachments, normalizedSessionContext);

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

    this.scheduleBackgroundInvocation({
      provider,
      agentId,
      sessionId,
      sessionPath,
      prompt,
      agentConfig,
      imageAttachment,
    });

    const summary = this.buildAsyncSummary(agentId, sessionId, sessionPath, attachments.length);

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

  private async persistSessionContext(
    sessionPath: string,
    provider: Provider,
    model: string | null,
    context: string | null
  ): Promise<void> {
    const configPath = path.join(sessionPath, 'session-config.json');
    const timestamp = new Date().toISOString();

    let existing: Record<string, unknown> | null = null;
    if (fs.existsSync(configPath)) {
      try {
        const raw = await fs.promises.readFile(configPath, 'utf-8');
        existing = JSON.parse(raw);
      } catch (error) {
        console.warn('⚠️ [CreateChatTool] Failed to parse existing session-config.json:', error);
      }
    }

    const nextConfig: Record<string, unknown> = {
      provider: (existing?.provider as string | undefined) ?? provider,
      model: (existing?.model as string | undefined) ?? model ?? null,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
      ...(existing ?? {}),
    };

    if (context) {
      nextConfig.context = context;
    } else if (existing?.context) {
      nextConfig.context = existing.context;
    }

    try {
      await fs.promises.writeFile(configPath, JSON.stringify(nextConfig, null, 2), 'utf-8');
    } catch (error) {
      console.warn('⚠️ [CreateChatTool] Failed to persist session-config.json:', error);
    }
  }

  private buildPrompt(
    initialText: string,
    attachments: ProcessedAttachment[],
    sessionContext: string | null
  ): string {
    const sections = [
      'You are being invoked via `p1_system_create_chat`. Answer the request below using the embedded attachments as context.',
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

  private buildAsyncSummary(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    attachmentCount: number
  ): string {
    const lines = [
      `📨 Chat request queued for agent ${agentId}.`,
      `Session ID: ${sessionId}`,
      `Working directory: ${sessionPath}`,
    ];

    if (attachmentCount > 0) {
      lines.push(`Attachments embedded: ${attachmentCount}`);
    }

    lines.push(
      '',
      'Next steps:',
      '1. Call `p1_system_wait` for 5-10 seconds to give the provider time to respond.',
      '2. Call `p1_system_view_chat` with this session ID to read the conversation.',
      'Repeat wait + view until the assistant finishes or a follow-up is needed.'
    );

    return lines.join('\n');
  }

  private scheduleBackgroundInvocation(params: {
    provider: Provider;
    agentId: string;
    sessionId: string;
    sessionPath: string;
    prompt: string;
    agentConfig?: AgentConfig | null;
    imageAttachment?: { path: string; mimeType: string };
  }): void {
    void (async () => {
      try {
        const answer = await this.invokeProvider({
          provider: params.provider,
          agentId: params.agentId,
          sessionId: params.sessionId,
          sessionPath: params.sessionPath,
          prompt: params.prompt,
          agentConfig: params.agentConfig,
          imageAttachment: params.imageAttachment,
        });

        this.appendConversationEntry(params.sessionPath, {
          role: 'assistant',
          content: answer,
          metadata: {
            provider: params.provider,
            source: this.id,
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(
          `[CreateChatTool] Provider invocation failed for session ${params.sessionId}:`,
          error
        );
        this.appendConversationEntry(params.sessionPath, {
          role: 'system',
          content: `⚠️ Provider invocation failed: ${message}`,
          metadata: {
            provider: params.provider,
            source: this.id,
            error: true,
          },
        });
      }
    })();
  }

  private async enableAgentMode(sessionId: string, sessionPath: string): Promise<void> {
    try {
      setSessionAutoApproveTools(sessionId, true);
      await updateSessionAgentMode(sessionPath, { autoApproveTools: true });
      console.log(
        `🤖 [CreateChatTool] Agent mode enabled (autoApproveTools=true) for session ${sessionId}`
      );
    } catch (error) {
      console.warn('⚠️ [CreateChatTool] Failed to enable agent mode for session:', error);
    }
  }
}
