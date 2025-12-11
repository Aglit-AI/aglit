import { SessionBugReport } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';

export type StoredBugReportRecord = {
  id: string;
  bug: SessionBugReport;
  recordedAt: string;
  source: 'user-submitted';
  reporterEmail?: string | null;
  reporterName?: string | null;
  metadata?: {
    userAgent?: string;
    clientIp?: string;
  };
};

type SubmissionMetadata = {
  reporterEmail?: string;
  reporterName?: string;
  userAgent?: string;
  clientIp?: string;
};

@singleton()
export class BugReportStorageService {
  private static readonly STORAGE_DB = 'telemetry/bugReports';
  private static readonly STORAGE_KEY = 'reports';
  private static readonly MAX_REPORTS = 1000;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {}

  async listReports(): Promise<StoredBugReportRecord[]> {
    const reports = await this.loadReports();
    return reports.sort(
      (a, b) => this.toTimestamp(b.recordedAt) - this.toTimestamp(a.recordedAt)
    );
  }

  async appendUserReports(
    bugs: SessionBugReport[],
    metadata: SubmissionMetadata = {}
  ): Promise<StoredBugReportRecord[]> {
    if (!Array.isArray(bugs) || bugs.length === 0) {
      return [];
    }

    const reports = await this.loadReports();
    const now = Date.now();

    const records = bugs.map((bug, index) => {
      const recordedAt = this.normalizeDate(bug?.date) ?? new Date(now + index).toISOString();
      return {
        id: `user-${recordedAt}-${Math.random().toString(36).slice(2, 8)}`,
        bug,
        recordedAt,
        source: 'user-submitted' as const,
        reporterEmail: metadata.reporterEmail ?? null,
        reporterName: metadata.reporterName ?? null,
        metadata: {
          userAgent: metadata.userAgent,
          clientIp: metadata.clientIp,
        },
      };
    });

    const merged = [...records, ...reports].slice(0, BugReportStorageService.MAX_REPORTS);
    await this.saveReports(merged);
    return records;
  }

  private async loadReports(): Promise<StoredBugReportRecord[]> {
    const stored = await this.storageManager.get<StoredBugReportRecord[] | null>(
      BugReportStorageService.STORAGE_DB,
      BugReportStorageService.STORAGE_KEY
    );

    if (!stored || !Array.isArray(stored)) {
      return [];
    }

    return stored
      .map(entry => ({
        ...entry,
        recordedAt: this.normalizeDate(entry.recordedAt) ?? new Date().toISOString(),
      }))
      .filter(entry => !!entry.bug?.name && !!entry.bug?.date && !!entry.bug?.stacktrace);
  }

  private async saveReports(records: StoredBugReportRecord[]): Promise<void> {
    await this.storageManager.put(
      BugReportStorageService.STORAGE_DB,
      BugReportStorageService.STORAGE_KEY,
      records
    );
  }

  private normalizeDate(value: string | undefined | null): string | undefined {
    if (!value || typeof value !== 'string') {
      return undefined;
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
