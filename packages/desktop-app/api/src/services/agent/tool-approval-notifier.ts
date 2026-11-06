import { container } from 'tsyringe';
import type {
  PendingApprovalEntry,
  PendingApprovalNotifier,
} from '../../runtime/desktop-approvals';
import { TaskEmailRelayService } from '../task/task-email-relay-service';

export class TaskEmailApprovalNotifier implements PendingApprovalNotifier {
  async notifyPendingApproval(entry: PendingApprovalEntry): Promise<void> {
    const emailRelayService = container.resolve(TaskEmailRelayService);
    const result = await emailRelayService.postToolApprovalRequest(
      entry.sessionId!,
      {
        id: entry.id,
        employeeId: entry.employeeId,
        toolName: entry.toolName,
        presentation: entry.presentation,
        ...(entry.userInputRequest ? { userInputRequest: entry.userInputRequest } : {}),
        ...(entry.approvalRequest ? { approvalRequest: entry.approvalRequest } : {}),
        ...(typeof entry.riskScore === 'number' ? { riskScore: entry.riskScore } : {}),
        ...(entry.previewPayload ? { previewPayload: entry.previewPayload } : {}),
        ...(entry.preview ? { preview: entry.preview } : {}),
      },
      { sessionPath: entry.sessionPath }
    );
    if (result.sent) {
      console.log('📨 [PausedToolService] Emailed pending approval:', {
        id: entry.id.slice(0, 8),
        sessionId: entry.sessionId,
        toolName: entry.toolName,
      });
    } else if (result.reason === 'no_target') {
      console.warn('⚠️ [PausedToolService] No email relay target for pending approval:', {
        id: entry.id.slice(0, 8),
        sessionId: entry.sessionId,
        sessionPath: entry.sessionPath,
        toolName: entry.toolName,
      });
    } else if (result.reason) {
      console.warn('⚠️ [PausedToolService] Failed to email pending approval:', {
        id: entry.id.slice(0, 8),
        sessionId: entry.sessionId,
        reason: result.reason,
        statusCode: result.statusCode,
        error: result.error,
      });
    }
  }
}
