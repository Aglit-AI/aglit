import { container, delay, inject, singleton } from 'tsyringe';
import { ChatHistoryService as RuntimeHistoryService, readSessionConfig } from '@aglit-ai/runtime-api/node/conversations/chat-history-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { randomUUID } from 'node:crypto';
import type { EmployeeNotifications } from '../agent/employee-notifications';
import { PausedToolService } from '../../runtime/desktop-approvals';
import { FileStorageManager } from '../core/file-storage-manager';
import { PerformanceMetricsService } from '../core/performance-metrics-service';
import { TaskService } from '../task/task-service';
import { AideControllerService } from '../task/aide-controller-service';
import { resolveHistoricalTaskCreationActor } from './task-lifecycle-presentation';
import type { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { TerminalService } from '../core/terminal/terminal-automation-service';
import { DefaultAgentService } from '../agent/default-agent-service';
import { normalizeParticipantEmails, type AgentConfig } from '@aglit-ai/types';
import { resolveCanonicalToolAppIcon } from '../tool/tool-presentation-icon';
import { emitEventToSession, isSessionActive, wasSessionFinalized } from './chat-orchestrator-service';
export * from '@aglit-ai/runtime-api/node/conversations/chat-history-service';

/** Desktop composition only; runtime-api owns history and its device-local store. */
@singleton()
export class ChatHistoryService extends RuntimeHistoryService {
  constructor(
    @inject('StorageManager') private readonly desktopStorage: FileStorageManager,
    @inject('LiveStreamControllerService') streams: LiveStreamControllerService,
    @inject(delay(() => PausedToolService)) approvals: PausedToolService,
    @inject(TaskService) tasks: TaskService,
    @inject(PerformanceMetricsService) metrics?: PerformanceMetricsService
  ) {
    super(desktopStorage, streams, approvals, tasks, metrics, {
      listAgents: async includeHidden => container.isRegistered('EmployeeManagementService')
        ? container.resolve<{ getAllAgents(includeHidden: boolean): Promise<AgentConfig[]> }>('EmployeeManagementService').getAllAgents(includeHidden)
        : DefaultAgentService.getAllAgents(),
      getAgent: employeeId => container.resolve<{ getAgent(id: string, options: { skipProviderHydration: boolean }): Promise<AgentConfig | null> }>('EmployeeManagementService').getAgent(employeeId, { skipProviderHydration: true }),
      closeTerminalSession: sessionId => container.resolve(TerminalService).closeSession(sessionId),
      emitEventToSession, isSessionActive, wasSessionFinalized, resolveCanonicalToolAppIcon,
      resolveTaskCreationActor: input => resolveHistoricalTaskCreationActor(input, {
        task: id => tasks.getTaskForExecution(id),
        creator: task => new AideControllerService(desktopStorage).creationSource(task),
        employeeName: async id => (await container.resolve<{ getAgent(id: string): Promise<AgentConfig | null> }>('EmployeeManagementService').getAgent(id))?.name,
      }),
    });
  }

  override async updateSessionParticipantEmails(
    employeeId: string,
    sessionId: string,
    emails: string[]
  ): Promise<string[]> {
    const sessionPath = resolveSessionPath(this.desktopStorage, { sessionId, employeeId });
    const previous = new Set(normalizeParticipantEmails(readSessionConfig(sessionPath)?.participantEmails));
    const participants = await super.updateSessionParticipantEmails(employeeId, sessionId, emails);
    const added = participants.filter(email => !previous.has(email));
    if (added.length) {
      try {
        const publisher = container.resolve<{
          publishSessionStartedAttention: EmployeeNotifications['publishSessionStartedAttention'];
        }>('EmployeeManagementService');
        await publisher.publishSessionStartedAttention({
          employeeId, sessionId, participantEmails: added,
          eventId: `participant-added:${sessionId}:${randomUUID()}`,
          createdAt: new Date().toISOString(),
        });
      } catch (error) {
        // Membership was saved. A notification failure must not invite mutation replay.
        console.warn('[ChatHistoryService] Participant attention unavailable:', error);
      }
    }
    return participants;
  }
}
