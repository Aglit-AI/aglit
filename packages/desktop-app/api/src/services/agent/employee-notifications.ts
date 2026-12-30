import { readAgentChatPolicy } from '../task/agent-chat-policy';
import * as fs from 'fs';
import { container } from 'tsyringe';
import { AgentConfig } from '@aglit-ai/types';
import path from 'path';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { clearUserCancelledFlag, isDesktopAppFocused, sendDesktopSessionCompletedNotification, wasSessionUserCancelled } from '../chat/chat-orchestrator-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { type ToolExecutionContext } from '../tool/tool-provider-types';
import { TaskService } from '../task/task-service';
import { PausedToolService, PendingApprovalEntry } from '../../runtime/desktop-approvals';
import { PushNotificationService } from '../remote/push-notification-service';
import { resolveCurrentNotificationSessionScope, resolveNotificationSessionScope, type NotificationSessionScope } from '../remote/notification-session-scope';
import { verboseLog, normalizeOptionalString } from './employee-tool-support';


interface EmployeeNotificationsPorts {
  getAgent: (employeeId: string, options?: {
    skipReload?: boolean;
    skipProviderHydration?: boolean;
}) => Promise<AgentConfig | null>;
  storageManager: FileStorageManager;
  toolApprovalService: PausedToolService;
}

/** Routes scoped employee notifications through the existing authenticated transports. */
export class EmployeeNotifications {

  constructor(private readonly ports: EmployeeNotificationsPorts) {}

  pushNotificationService?: PushNotificationService;


  public setPushNotificationService(service: PushNotificationService): void {
    this.pushNotificationService = service;
  }


  resolveNotificationSessionScope(
    employeeId: string,
    sessionId: string
  ): NotificationSessionScope {
    return resolveNotificationSessionScope(this.ports.storageManager, employeeId, sessionId);
  }


  async resolveNotificationRecipientEmails(
    employeeId: string,
    sessionId: string
  ): Promise<string[]> {
    const scope = this.resolveNotificationSessionScope(employeeId, sessionId);
    if (
      Array.isArray(scope.allowedNotificationRecipientEmails) &&
      scope.allowedNotificationRecipientEmails.length > 0
    ) {
      return scope.allowedNotificationRecipientEmails;
    }

    // Local owner sessions created before notification-recipient metadata was
    // persisted still have an authenticated public API identity. Target only
    // that authenticated owner; never infer a recipient from route/session IDs.
    const currentUserEmail = (await this.getCurrentUserEmail())?.trim().toLowerCase();
    return currentUserEmail ? [currentUserEmail] : [];
  }


  async resolveNotificationAgentName(employeeId: string): Promise<string> {
    const agent = await this.ports.getAgent(employeeId, { skipProviderHydration: true });
    if (!agent?.name?.trim()) throw new Error('Employee profile name unavailable');
    return agent.name.trim();
  }


  // Only routine events use this gate. Never filter approvals or requests for input.
  private async quiet(sessionId?: string, taskId?: string): Promise<boolean> {
    try {
      const tasks = container.resolve(TaskService);
      const task = taskId ? await tasks.getTaskForLifecycle(taskId)
        : sessionId ? await tasks.resolveTaskBySessionId(sessionId) : null;
      const policy = readAgentChatPolicy(task);
      if (policy) return !policy.notifications;
      // A first message can arrive before its task link has been saved.
      if (!task && sessionId) {
        const dir = resolveSessionPath(this.ports.storageManager, { sessionId });
        const config = JSON.parse(await fs.promises.readFile(path.join(dir, 'session-config.json'), 'utf8'));
        return readAgentChatPolicy(config)?.notifications === false;
      }
    } catch { /* Missing context preserves normal delivery. */ }
    return false;
  }

  async resolveNotificationTaskContext(sessionId: string): Promise<{
    taskId?: string;
    taskName?: string;
    taskTicketId?: string;
    assignedEmployeeId?: string;
    isRecurring?: boolean;
  }> {
    try {
      const task = await container.resolve(TaskService).resolveTaskBySessionId(sessionId);
      if (!task) return {};
      const taskRecord = task as typeof task & { ticketId?: string };
      const assignedEmployeeId =
        typeof task.sequence?.tool?.config?.employeeId === 'string'
          ? task.sequence.tool.config.employeeId.trim() || undefined
          : undefined;
      const isRecurring = Array.isArray(task.trigger)
        ? task.trigger.some(trigger => {
            const record = trigger as unknown as { type?: string; frequency?: string };
            return record.type === 'time' && record.frequency !== 'once';
          })
        : false;
      return {
        taskId: typeof task.id === 'string' ? task.id.trim() || undefined : undefined,
        taskName: typeof task.name === 'string' ? task.name.trim() || undefined : undefined,
        taskTicketId:
          typeof taskRecord.ticketId === 'string'
            ? taskRecord.ticketId.trim() || undefined
            : undefined,
        assignedEmployeeId,
        isRecurring,
      };
    } catch (error) {
      console.warn('[EmployeeManagementService] Failed to resolve notification task context:', error);
      return {};
    }
  }


  resolveNotificationSessionOwner(sessionId: string): {
    employeeId?: string;
    agentName?: string;
  } {
    try {
      const sessionPath = resolveSessionPath(this.ports.storageManager, { sessionId });
      const readObject = (fileName: string): Record<string, unknown> => {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(sessionPath, fileName), 'utf-8'));
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
        } catch {
          return {};
        }
      };
      const sessionConfig = readObject('session-config.json');
      const agentSnapshot = readObject('agent.json');
      return {
        employeeId:
          normalizeOptionalString(sessionConfig.employeeId) ??
          normalizeOptionalString(agentSnapshot.employeeId) ??
          normalizeOptionalString(agentSnapshot.id) ??
          undefined,
        agentName:
          normalizeOptionalString(sessionConfig.agentName) ??
          normalizeOptionalString(agentSnapshot.agentName) ??
          normalizeOptionalString(agentSnapshot.name) ??
          undefined,
      };
    } catch {
      return {};
    }
  }


  formatApprovalNotificationToolArgs(
    resolvedToolId: string,
    args: Record<string, unknown>
  ): string | undefined {
    const normalizedToolId = resolvedToolId.trim().toLowerCase();
    const action = normalizeOptionalString(args.action);
    if (normalizedToolId.includes('terminal')) {
      const command = normalizeOptionalString(args.text) ?? normalizeOptionalString(args.command);
      if (command) {
        return `${action ? `Action: ${action} — ` : ''}Command: ${command}`;
      }
    }
    return action ? `Action: ${action}` : undefined;
  }


  async notifyEmailRelayPendingApproval(pendingEntry: PendingApprovalEntry): Promise<void> {
    if (
      pendingEntry.pausedType === 'manual' ||
      pendingEntry.status !== 'pending' ||
      !pendingEntry.sessionId
    ) {
      return;
    }

    try {
      const { TaskEmailRelayService } = await import('../task/task-email-relay-service');
      const emailRelayService = container.resolve(TaskEmailRelayService);
      const result = await emailRelayService.postToolApprovalRequest(
        pendingEntry.sessionId,
        {
          id: pendingEntry.id,
          employeeId: pendingEntry.employeeId,
          toolName: pendingEntry.toolName,
          presentation: pendingEntry.presentation,
          ...(pendingEntry.approvalRequest
            ? { approvalRequest: pendingEntry.approvalRequest }
            : {}),
          ...(typeof pendingEntry.riskScore === 'number'
            ? { riskScore: pendingEntry.riskScore }
            : {}),
          ...(pendingEntry.previewPayload ? { previewPayload: pendingEntry.previewPayload } : {}),
          ...(pendingEntry.preview ? { preview: pendingEntry.preview } : {}),
        },
        {
          sessionPath: pendingEntry.sessionPath,
        }
      );
      if (result.sent) {
        console.log('📨 [EmployeeManagementService] Emailed pending approval:', {
          id: pendingEntry.id.slice(0, 8),
          sessionId: pendingEntry.sessionId,
          toolName: pendingEntry.toolName,
        });
      } else if (result.reason === 'no_target') {
        console.warn('⚠️ [EmployeeManagementService] No email relay target for pending approval:', {
          id: pendingEntry.id.slice(0, 8),
          sessionId: pendingEntry.sessionId,
          sessionPath: pendingEntry.sessionPath,
          toolName: pendingEntry.toolName,
        });
      } else if (result.reason && result.reason !== 'duplicate') {
        console.warn('⚠️ [EmployeeManagementService] Failed to email pending approval:', {
          id: pendingEntry.id.slice(0, 8),
          sessionId: pendingEntry.sessionId,
          reason: result.reason,
          statusCode: result.statusCode,
          error: result.error,
        });
      }
    } catch (error) {
      console.warn(
        '⚠️ [EmployeeManagementService] Failed to notify email relay for pending approval:',
        {
          id: pendingEntry.id.slice(0, 8),
          sessionId: pendingEntry.sessionId,
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }
  }


  /** Surface admitted work immediately, even before its first assistant reply. */
  public async publishSessionStartedAttention(input: {
    employeeId: string; sessionId: string; eventId: string; createdAt: string;
    participantEmails?: readonly string[];
  }): Promise<void> {
    if (await this.quiet(input.sessionId)) return;
    if (!this.pushNotificationService) return;
    const scope = await resolveCurrentNotificationSessionScope(this.ports.storageManager, input.employeeId, input.sessionId);
    // A membership change may announce the chat to its newly added members.
    // Intersect that selection with the current persisted audience.
    const added = input.participantEmails && new Set(input.participantEmails);
    const recipients = (scope.allowedNotificationRecipientEmails ?? [])
      .filter(email => !added || added.has(email));
    if (!scope.deviceId || recipients.length === 0) return;
    const [agentName, task] = await Promise.all([
      this.resolveNotificationAgentName(input.employeeId),
      this.resolveNotificationTaskContext(input.sessionId),
    ]);
    await this.pushNotificationService.publishInAppAttention({
      type: 'task_updated',
      title: task.taskName || agentName,
      body: added ? 'Chat shared with you' : 'Work started',
      data: {
        employeeId: input.employeeId, sessionId: input.sessionId,
        eventId: input.eventId, createdAt: input.createdAt,
        deviceId: scope.deviceId, attentionKind: 'open_window',
        agentName, taskId: task.taskId, taskName: task.taskName, ticketId: task.taskTicketId,
      },
    }, recipients);
  }

  /** A persisted reply is activity even when the chat's task is still unfinished. */
  public async publishSessionReplyAttention(input: {
    employeeId: string; sessionId: string; eventId: string; createdAt: string; text: string;
  }): Promise<void> {
    if (await this.quiet(input.sessionId)) return;
    if (!this.pushNotificationService || wasSessionUserCancelled(input.sessionId)) return;
    const scope = this.resolveNotificationSessionScope(input.employeeId, input.sessionId);
    const recipients = scope.allowedNotificationRecipientEmails ??
      await this.resolveNotificationRecipientEmails(input.employeeId, input.sessionId);
    if (!scope.deviceId || recipients.length === 0) return;
    const [agentName, task] = await Promise.all([
      this.resolveNotificationAgentName(input.employeeId),
      this.resolveNotificationTaskContext(input.sessionId),
    ]);
    const agent = await this.ports.getAgent(input.employeeId, { skipProviderHydration: true });
    if (agent?.hidden) return;
    if (!isDesktopAppFocused()) {
      sendDesktopSessionCompletedNotification(agentName, input.text, undefined, {
        taskName: task.taskName, taskTicketId: task.taskTicketId, attentionKind: 'speak',
      });
    }
    // Native commentary replaces the old speak action. Use the same scoped
    // publisher for mobile push and authenticated desktop/web attention.
    await this.pushNotificationService.sendSessionCompletedNotification(
      await this.getCurrentUserAccessToken(), input.employeeId, input.sessionId, {
        agentName, finalMessage: input.text, attentionKind: 'speak',
        replyEvent: { id: input.eventId, createdAt: input.createdAt },
        deviceId: scope.deviceId, taskName: task.taskName,
        taskTicketId: task.taskTicketId, allowedNotificationRecipientEmails: recipients,
      }
    );
  }

  /**
   * Send a push notification when a session completes
   *
   * Does NOT send notifications for:
   * - User-cancelled sessions (manually stopped by the user)
   *
   * @param employeeId - Agent identifier
   * @param agentName - Agent display name
   * @param sessionId - Session identifier
   * @param finalMessage - The canonical native final message (notification body)
   * @param initialUserMessage - The first user message in the session (for notification title)
   * @param imageUrl - Optional URL to an image to display in the notification (visual proof)
   */
  public async sendSessionCompletedPushNotification(
    employeeId: string,
    agentName: string,
    sessionId: string,
    finalMessage: string,
    initialUserMessage: string,
    imageUrl?: string,
    attentionKind: 'reply' | 'speak' = 'reply',
    replyEvent?: { id: string; createdAt: string }
  ): Promise<void> {
    if (await this.quiet(sessionId)) return;
    console.log(
      `🔔 [EmployeeManagementService] sendSessionCompletedPushNotification called: agent=${employeeId}, session=${sessionId}, hasFinalMessage=${!!finalMessage}, hasImageUrl=${!!imageUrl}`
    );
    if (imageUrl) {
      console.log(`🔔 [EmployeeManagementService] Image URL for notification: ${imageUrl}`);
    }

    // Check if this was a user-cancelled session - don't send notifications for manual stops
    if (wasSessionUserCancelled(sessionId)) {
      console.log(
        `🔔 [EmployeeManagementService] Skipping push notification for user-cancelled session: ${sessionId}`
      );
      clearUserCancelledFlag(sessionId);
      return;
    }

    if (!this.pushNotificationService) {
      console.log('🔔 [EmployeeManagementService] Push notification service not available');
      return;
    }

    const accessToken = await this.getCurrentUserAccessToken();
    console.log(
      `🔔 [EmployeeManagementService] Access token for notification: ${accessToken ? 'present' : 'none'}`
    );
    // Missing OS-push credentials must not suppress authenticated in-app attention.
    // The shared publisher retains the relay's own authentication boundary.

    try {
      const taskContext = await this.resolveNotificationTaskContext(sessionId);
      const sessionOwner = this.resolveNotificationSessionOwner(sessionId);
      // The persisted session owner is the agent that actually produced this
      // completion. A task may still point at the parent/orchestrating agent
      // after launching a delegated session, so task assignment is fallback
      // routing context only and must not override the session identity.
      const notificationEmployeeId = sessionOwner.employeeId || taskContext.assignedEmployeeId || employeeId;
      const notificationRecipientEmails = await this.resolveNotificationRecipientEmails(
        notificationEmployeeId,
        sessionId
      );
      if (taskContext.taskId && attentionKind === 'reply') {
        // A task completion notification is the persisted respond_to_user handoff itself.
        // Never manufacture one from task metadata. Text and file outcomes are valid;
        // attach a proof image when the completed work has visual evidence.
        if (!finalMessage.trim()) {
          console.warn(
            `⚠️ [EmployeeManagementService] Skipping task completion notification without respond_to_user message: ${sessionId}`
          );
          return;
        }
      }
      const results = await this.pushNotificationService.sendSessionCompletedNotification(
        accessToken,
        notificationEmployeeId,
        sessionId,
        {
          agentName: await this.resolveNotificationAgentName(notificationEmployeeId),
          finalMessage,
          imageUrl,
          attentionKind,
          replyEvent,
          allowedNotificationRecipientEmails: notificationRecipientEmails,
          taskName: taskContext.taskName,
          taskTicketId: taskContext.taskTicketId,
          isRecurring: taskContext.isRecurring,
          ...this.resolveNotificationSessionScope(notificationEmployeeId, sessionId),
        }
      );

      console.log(`🔔 [EmployeeManagementService] Push notification results:`, results);
      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [EmployeeManagementService] Sent session completed push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        console.log('🔔 [EmployeeManagementService] No devices registered for push notifications');
      }
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to send push notification:', error);
    }
  }


  public async sendTaskClarificationRequiredPushNotification(
    employeeId: string,
    agentName: string,
    sessionId: string,
    summary: string,
    imageUrl?: string,
    sourceEventId?: string,
    reason: 'question' | 'stalled' = 'question',
    nativeQuestionId?: string | null,
    nativeQuestionChoices?: readonly string[]
  ): Promise<'manager' | 'manager_failed' | undefined> {
    
    if (!this.pushNotificationService) return;
    const accessToken = await this.getCurrentUserAccessToken();
    try {
      const taskContext = await this.resolveNotificationTaskContext(sessionId);
      // The request_clarification caller passes the executing provider's agent identity.
      // Persisted session/task metadata may still describe the parent that launched it, so
      // it is fallback presentation context only and must never override the live agent.
      const notificationEmployeeId = employeeId;
      const notificationRecipientEmails = await this.resolveNotificationRecipientEmails(
        notificationEmployeeId,
        sessionId
      );
      const notificationAgentName = await this.resolveNotificationAgentName(notificationEmployeeId);
      await this.pushNotificationService.sendTaskClarificationRequiredNotification(
        accessToken,
        notificationEmployeeId,
        sessionId,
        summary,
        {
          agentName: notificationAgentName,
          ...taskContext,
          imageUrl,
          toolExecutionId: sourceEventId,
          nativeQuestionId,
          nativeQuestionChoices,
          reason,
          allowedNotificationRecipientEmails: notificationRecipientEmails,
          ...this.resolveNotificationSessionScope(notificationEmployeeId, sessionId),
        }
      );
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to send clarification push:', error);
    }
  }


  public async sendTodoCompletedPushNotification(
    employeeId: string,
    agentName: string,
    sessionId: string,
    todoId: string,
    todoContent: string,
    completionSummary: string,
    imageUrl?: string,
    evidence?: { toolExecutionId?: string; toolName?: string }
  ): Promise<void> {
    if (await this.quiet(sessionId)) return;
    console.log(
      `🔔 [EmployeeManagementService] sendTodoCompletedPushNotification called: agent=${employeeId}, session=${sessionId}, hasImageUrl=${!!imageUrl}`
    );

    if (!this.pushNotificationService) {
      console.log('🔔 [EmployeeManagementService] Push notification service not available');
      return;
    }

    const accessToken = await this.getCurrentUserAccessToken();
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) {
      console.log(
        '🔔 [EmployeeManagementService] No access token available for todo push notification'
      );
      return;
    }

    try {
      const taskContext = await this.resolveNotificationTaskContext(sessionId);
      // The executing agent owns the todo evidence. Delegated tasks can retain
      // their manager's assignment; that must not change the proof's asset scope.
      const notificationEmployeeId = employeeId;
      // Todos also belong to ordinary chats and migrated manager sessions. A task
      // ticket enriches the title; it is not a notification authorization boundary.
      // Recipient authorization still comes from the authenticated session scope.
      const notificationRecipientEmails = await this.resolveNotificationRecipientEmails(
        notificationEmployeeId,
        sessionId
      );
      const notificationAgentName = await this.resolveNotificationAgentName(notificationEmployeeId);
      const notificationScope = this.resolveNotificationSessionScope(
        notificationEmployeeId,
        sessionId
      );
      const results = await this.pushNotificationService.sendTodoCompletedNotification(
        accessToken,
        notificationEmployeeId,
        sessionId,
        {
          agentName: notificationAgentName,
          todoId,
          todoContent,
          completionSummary,
          imageUrl: imageUrl?.trim() || undefined,
          toolExecutionId: evidence?.toolExecutionId,
          toolName: evidence?.toolName,
          taskTicketId: taskContext.taskTicketId,
          taskName: taskContext.taskName,
          allowedNotificationRecipientEmails: notificationRecipientEmails,
          ...notificationScope,
        }
      );

      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [EmployeeManagementService] Sent todo completed push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        console.log(
          '🔔 [EmployeeManagementService] No devices registered for todo push notifications'
        );
      }
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to send todo push notification:', error);
    }
  }


  public async sendAgentMessagePushNotification(
    employeeId: string,
    recipientName: string,
    sessionId: string,
    senderName: string,
    message: string
  ): Promise<void> {
    if (await this.quiet(sessionId)) return;
    if (!this.pushNotificationService) return;
    const accessToken = await this.getCurrentUserAccessToken();
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) return;
    try {
      const scope = this.resolveNotificationSessionScope(employeeId, sessionId);
      const task = await this.resolveNotificationTaskContext(sessionId).catch(() => null);
      await this.pushNotificationService.sendAgentMessageNotification(
        accessToken,
        employeeId,
        sessionId,
        {
          senderName,
          recipientName:
            (await this.resolveNotificationAgentName(employeeId)),
          message,
          taskName: task?.taskName,
          ticketId: task?.taskTicketId,
          deviceId: scope.deviceId,
          allowedNotificationRecipientEmails: await this.resolveNotificationRecipientEmails(
            employeeId,
            sessionId
          ),
        }
      );
    } catch (error) {
      console.warn('[EmployeeManagementService] Failed to send agent message push:', error);
    }
  }


  public async sendTaskCreatedPushNotification(
    employeeId: string,
    agentName: string,
    taskId: string,
    taskName: string,
    options?: {
      ticketId?: string;
        sessionId?: string;
      imageUrl?: string;
      toolReason?: string;
      assignedByName?: string;
      allowedNotificationRecipientEmails?: string[];
      accessToken?: string;
    }
  ): Promise<void> {
    if (await this.quiet(options?.sessionId, taskId)) return;
    console.log(
      `🔔 [EmployeeManagementService] sendTaskCreatedPushNotification called: agent=${employeeId}, task=${taskId}`
    );

    if (!this.pushNotificationService) {
      console.log('🔔 [EmployeeManagementService] Push notification service not available');
      return;
    }

    const accessToken = options?.accessToken?.trim() || (await this.getCurrentUserAccessToken());
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) {
      console.log(
        '🔔 [EmployeeManagementService] No access token available for task push notification'
      );
      return;
    }

    try {
      const sessionScope = options?.sessionId
        ? this.resolveNotificationSessionScope(employeeId, options.sessionId)
        : {};
      const notificationAgentName = await this.resolveNotificationAgentName(employeeId);
      const results = await this.pushNotificationService.sendTaskCreatedNotification(
        accessToken,
        employeeId,
        taskId,
        {
          agentName: notificationAgentName,
          taskName,
          ticketId: options?.ticketId,
          deviceId: sessionScope.deviceId,
            sessionId: options?.sessionId,
          imageUrl: options?.imageUrl,
          toolReason: options?.toolReason,
          assignedByName: options?.assignedByName,
          allowedNotificationRecipientEmails: options?.allowedNotificationRecipientEmails,
        }
      );

      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [EmployeeManagementService] Sent task created push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        console.log(
          '🔔 [EmployeeManagementService] No devices registered for task push notifications'
        );
      }
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to send task push notification:', error);
    }
  }


  public async sendTaskUpdatedPushNotification(
    employeeId: string,
    agentName: string,
    taskId: string,
    taskName: string,
    options?: {
      ticketId?: string;
        sessionId?: string;
      status?: string;
      imageUrl?: string;
      isRecurring?: boolean;
      accessToken?: string;
      progressMessage?: string;
      taskRunId?: string;
      taskUpdateInterval?: number;
      attentionKind?: 'speak';
    }
  ): Promise<boolean> {
    if (await this.quiet(options?.sessionId, taskId)) return false;
    
    if (!this.pushNotificationService) return false;
    const accessToken = options?.accessToken?.trim() || (await this.getCurrentUserAccessToken());
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) {
      console.warn('⚠️ [EmployeeManagementService] No active access token for task update push');
      return false;
    }
    try {
      const sessionScope = options?.sessionId
        ? this.resolveNotificationSessionScope(employeeId, options.sessionId)
        : {};
      const notificationAgentName = await this.resolveNotificationAgentName(employeeId);
      const results = await this.pushNotificationService.sendTaskUpdatedNotification(
        accessToken,
        employeeId,
        taskId,
        {
          agentName: notificationAgentName,
          taskName,
          ticketId: options?.ticketId,
          status: options?.status,
          imageUrl: options?.imageUrl,
          isRecurring: options?.isRecurring,
          progressMessage: options?.progressMessage,
          taskRunId: options?.taskRunId,
          taskUpdateInterval: options?.taskUpdateInterval,
          attentionKind: options?.attentionKind,
          deviceId: sessionScope.deviceId,
            sessionId: options?.sessionId,
        }
      );
      return results.some(result => result.success && result.suppressed !== true);
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to send task update push:', error);
      return false;
    }
  }


  public async sendTodoCancelledPushNotification(
    employeeId: string,
    agentName: string,
    sessionId: string,
    todoId: string,
    todoContent: string,
    cancelledReason: string,
    cancelledType?: string
  ): Promise<void> {
    if (await this.quiet(sessionId)) return;
    console.log(
      `🔔 [EmployeeManagementService] sendTodoCancelledPushNotification called: agent=${employeeId}, session=${sessionId}, cancelledType=${cancelledType ?? 'none'}`
    );

    if (!this.pushNotificationService) {
      console.log('🔔 [EmployeeManagementService] Push notification service not available');
      return;
    }

    const accessToken = await this.getCurrentUserAccessToken();
    if (!accessToken && !this.pushNotificationService.canUseManagedDeviceIdentity()) {
      console.log(
        '🔔 [EmployeeManagementService] No access token available for todo push notification'
      );
      return;
    }

    try {
      const notificationRecipientEmails = await this.resolveNotificationRecipientEmails(
        employeeId,
        sessionId
      );
      const results = await this.pushNotificationService.sendTodoCancelledNotification(
        accessToken,
        employeeId,
        sessionId,
        {
          agentName: await this.resolveNotificationAgentName(employeeId),
          todoId,
          todoContent,
          cancelledReason,
          cancelledType,
          allowedNotificationRecipientEmails: notificationRecipientEmails,
          ...this.resolveNotificationSessionScope(employeeId, sessionId),
        }
      );

      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [EmployeeManagementService] Sent todo cancelled push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        console.log(
          '🔔 [EmployeeManagementService] No devices registered for todo push notifications'
        );
      }
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to send todo push notification:', error);
    }
  }


  /**
   * Send a push notification when a tool requires approval
   */
  async sendToolApprovalPushNotification(
    employeeId: string,
    agentName: string,
    sessionId: string,
    toolExecutionId: string,
    toolName: string,
    toolReason?: string,
    approvalRequest?: string,
    actionLabel?: string | null,
    appIcon?: string | null,
    toolArgs?: string,
    approvalImage?: string
  ): Promise<void> {
    if (!this.pushNotificationService) {
      verboseLog('🔔 [EmployeeManagementService] Push notification service not available');
      return;
    }

    try {
      // Relay credentials are optional for publishing authorized in-app attention.
      const accessToken = await this.getCurrentUserAccessToken();
      const notificationAgentName = await this.resolveNotificationAgentName(employeeId);
      const taskContext = await this.resolveNotificationTaskContext(sessionId);
      const isStillPending = () => {
        const entry = this.ports.toolApprovalService.getPendingApproval(toolExecutionId);
        return entry?.status === 'pending' && entry.employeeId === employeeId && entry.sessionId === sessionId;
      };
      if (!isStillPending()) return;
      const results = await this.pushNotificationService.sendToolApprovalNotification(
        accessToken,
        employeeId,
        sessionId,
        toolExecutionId,
        {
          agentName: notificationAgentName,
          toolName,
          toolReason,
          approvalRequest,
          actionLabel,
          appIcon,
          toolArgs,
          approvalImage,
          hasApprovalResource: Boolean(this.ports.toolApprovalService.getPendingApproval(toolExecutionId)?.approvalResource),
          ...taskContext,
          ...this.resolveNotificationSessionScope(employeeId, sessionId),
          isStillPending,
        }
      );

      const successCount = results.filter(r => r.success).length;
      if (successCount > 0) {
        console.log(
          `🔔 [EmployeeManagementService] Sent tool approval push notification to ${successCount} device(s)`
        );
      } else if (results.length === 0) {
        verboseLog('🔔 [EmployeeManagementService] No devices registered for push notifications');
      }
    } catch (error) {
      console.warn('⚠️ [EmployeeManagementService] Failed to send push notification:', error);
    }
  }


  /**
   * Get the current user's email from the user information service
   */
  async getCurrentUserEmail(): Promise<string | null> {
    try {
      // OAuth sessions are stored under 'oauth' namespace with 'sessions' key
      const sessions = await this.ports.storageManager.get<any>('oauth', 'sessions');
      if (sessions?.userSessions) {
        const sessionValues = Object.values(sessions.userSessions) as any[];
        const activeSession = sessionValues.find(s => s?.session?.isActive);
        return activeSession?.user?.email || null;
      }
      return null;
    } catch (error) {
      verboseLog('⚠️ [EmployeeManagementService] Failed to get current user email:', error);
      return null;
    }
  }


  public async manageUserNotificationPreferences(
    context: ToolExecutionContext | undefined,
    preferences?: Record<string, boolean>
  ) {
    if (!context?.employeeId || !context.sessionId || context.employeeTaskDelegation) {
      throw new Error('Notification settings require the authenticated local user context');
    }
    // Remote callers must never inherit a different local account when their token is absent.
    const accessToken = context.publicApiAccessToken ??
      (context.isRemoteSession ? null : await this.getCurrentUserAccessToken());
    if (!accessToken) throw new Error('Sign in to manage user notification preferences');
    const { createDesktopPublicApiClient, createBearerAuthHeaders } = await import('../../utils/public-api-client');
    const client = createDesktopPublicApiClient();
    const response = await client.invoke('/users/me/push/preferences', {
      ...(preferences ? { preferences } : {}),
    }, { headers: createBearerAuthHeaders(accessToken) });
    if (!response.success) throw new Error('Notification preference update failed');
    return response;
  }


  async getCurrentUserAccessToken(): Promise<string | null> {
    try {
      // OAuth sessions are stored under 'oauth' namespace with 'sessions' key
      const sessions = await this.ports.storageManager.get<any>('oauth', 'sessions');
      if (sessions?.userSessions) {
        const sessionValues = Object.values(sessions.userSessions) as any[];
        const activeSession = sessionValues.find(s => s?.session?.isActive);
        const accessToken = activeSession?.tokens?.accessToken;
        if (accessToken) {
          const expiresAtMs = new Date(activeSession?.tokens?.expiresAt ?? '').getTime();
          const tokenIsUsable = !Number.isFinite(expiresAtMs) || expiresAtMs - Date.now() > 60_000;
          if (tokenIsUsable) {
            return accessToken;
          }
        }

        if (activeSession?.tokens?.refreshToken) {
          const { UserOAuthRouter } = await import('../../routers/user-oauth-router');
          const refreshedAccessToken = await UserOAuthRouter.refreshAccessToken(
            this.ports.storageManager
          );
          if (refreshedAccessToken) {
            return refreshedAccessToken;
          }
        }
      }
      return null;
    } catch (error) {
      verboseLog('⚠️ [EmployeeManagementService] Failed to get current user access token:', error);
      return null;
    }
  }
}
