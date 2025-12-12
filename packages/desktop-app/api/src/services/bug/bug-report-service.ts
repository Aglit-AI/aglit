import {
  AggregatedBugReport,
  SessionBugReport,
  SessionConversation,
  SessionHistoryQuery,
} from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ChatHistoryService } from '../chat/chat-history-service';
import {
  BugReportStorageService,
  StoredBugReportRecord,
} from './bug-report-storage-service';

type FeedDirection = 'before' | 'after';

export interface BugReportFeedOptions {
  limit?: number;
  cursor?: string;
  direction?: FeedDirection;
  sessionSampleSize?: number;
}

export interface RecordUserBugOptions {
  reporterEmail?: string;
  reporterName?: string;
  userAgent?: string;
  clientIp?: string;
}

@singleton()
export class BugReportService {
  constructor(
    @inject(ChatHistoryService) private readonly sessionHistoryService: ChatHistoryService,
    private readonly storageService: BugReportStorageService
  ) {}

  async recordUserReports(
    bugs: SessionBugReport[],
    metadata: RecordUserBugOptions = {}
  ): Promise<void> {
    await this.storageService.appendUserReports(bugs, metadata);
  }

  async getBugReportFeed(
    options: BugReportFeedOptions = {}
  ): Promise<{ items: AggregatedBugReport[]; nextCursor?: string }> {
    const { limit = 100, cursor, direction = 'before', sessionSampleSize } = options;
    const clampedLimit = Math.min(Math.max(limit, 1), 250);
    const sessionLimit = sessionSampleSize
      ? Math.min(Math.max(sessionSampleSize, clampedLimit), 500)
      : Math.min(Math.max(clampedLimit * 3, 60), 500);

    const [sessionReports, userReports] = await Promise.all([
      this.collectSessionReports(sessionLimit),
      this.collectUserReports(),
    ]);

    const combined = [...sessionReports, ...userReports];
    combined.sort((a, b) => this.toTimestamp(b.recordedAt) - this.toTimestamp(a.recordedAt));

    const cursorTimestamp = cursor ? this.toTimestamp(cursor) : 0;
    const filtered =
      cursorTimestamp === 0
        ? combined
        : combined.filter(entry =>
            direction === 'after'
              ? this.toTimestamp(entry.recordedAt) > cursorTimestamp
              : this.toTimestamp(entry.recordedAt) < cursorTimestamp
          );

    const page = filtered.slice(0, clampedLimit);
    const nextCursor =
      page.length === clampedLimit
        ? direction === 'after'
          ? page[page.length - 1]?.recordedAt
          : page[page.length - 1]?.recordedAt
        : undefined;

    return {
      items: page,
      nextCursor,
    };
  }

  private async collectSessionReports(limit: number): Promise<AggregatedBugReport[]> {
    const query: SessionHistoryQuery = {
      limit,
      sortBy: 'lastActivity',
      sortOrder: 'desc',
      includeMessages: true,
      includeToolExecutions: false,
    };

    const history = await this.sessionHistoryService.getRecentConversations(query);
    const conversations = Array.isArray(history.conversations)
      ? (history.conversations as SessionConversation[])
      : [];

    const entries: AggregatedBugReport[] = [];
    conversations.forEach(conversation => {
      if (!conversation?.bugs || conversation.bugs.length === 0) {
        return;
      }
      conversation.bugs.forEach((bug, index) => {
        const recordedAt =
          bug.date || this.toIsoString(conversation.lastActivity) || new Date().toISOString();
        entries.push({
          id: `${conversation.id}#${index}`,
          bug,
          recordedAt,
          source: 'agent-finalize',
          agentId: conversation.agentId,
          agentName: conversation.agentName,
          sessionId: conversation.id,
          sessionTitle: conversation.title,
          provider: conversation.sessionContext?.providerSettings?.chatProvider,
          model: conversation.sessionContext?.providerSettings?.chatModel,
        });
      });
    });

    return entries;
  }

  private async collectUserReports(): Promise<AggregatedBugReport[]> {
    const reports = await this.storageService.listReports();
    return reports.map(entry => this.toAggregated(entry));
  }

  private toAggregated(entry: StoredBugReportRecord): AggregatedBugReport {
    return {
      id: entry.id,
      bug: entry.bug,
      recordedAt: entry.recordedAt,
      source: entry.source,
      reporterEmail: entry.reporterEmail ?? undefined,
      reporterName: entry.reporterName ?? undefined,
    };
  }

  private toIsoString(value: Date | string | undefined | null): string | undefined {
    if (!value) {
      return undefined;
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
    const timestamp = Date.parse(value);
    if (Number.isNaN(timestamp)) {
      return undefined;
    }
    return new Date(timestamp).toISOString();
  }

  private toTimestamp(value: string | undefined | null): number {
    if (!value) {
      return 0;
    }
    const timestamp = Date.parse(value);
    return Number.isNaN(timestamp) ? 0 : timestamp;
  }
}
