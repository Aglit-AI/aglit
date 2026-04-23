import { Request, Response } from 'express';
import { sanitizeBugReports } from '@aglit-ai/types';

import { BugReportService } from '../services/bug/bug-report-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../services/core/oauth-storage-schema';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { getInternalAdminEmail, isInternalAdminEmail } from '../utils/internal-admin';

interface BugReportRouterDependencies {
  bugReportService: BugReportService;
  storageManager: FileStorageManager;
}

export function createBugReportRouter(
  deps: BugReportRouterDependencies,
  config?: BaseRouterConfig
) {
  const { bugReportService, storageManager } = deps;
  const INTERNAL_BUG_REPORT_EMAIL = getInternalAdminEmail();

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'bug-reports',
    enableCSRF: false,
  });
  const router = baseRouter.getRawRouter();

  const resolveCurrentUserEmail = async (): Promise<string | null> => {
    try {
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );
      if (!unifiedStorage?.userSessions) {
        return null;
      }
      const sessions = Object.values(unifiedStorage.userSessions) as UserOAuthSession[];
      const activeSession = sessions.find(session => session.session.isActive);
      return activeSession?.user.email || null;
    } catch (error) {
      console.warn('⚠️ [BugReportRouter] Failed to resolve current user email:', error);
      return null;
    }
  };

  router.post('/', async (req: Request, res: Response) => {
    try {
      const body = req.body;
      const reporterEmail =
        typeof body?.reporterEmail === 'string' ? body.reporterEmail.trim() : undefined;
      const reporterName =
        typeof body?.reporterName === 'string' ? body.reporterName.trim() : undefined;

      const payload = Array.isArray(body)
        ? body
        : Array.isArray(body?.bugs)
          ? body.bugs
          : body && typeof body === 'object'
            ? [body]
            : [];

      const normalized = sanitizeBugReports(payload);
      if (normalized.error) {
        return res.status(400).json({
          success: false,
          error: normalized.error,
        });
      }

      await bugReportService.recordUserReports(normalized.bugs ?? [], {
        reporterEmail,
        reporterName,
        userAgent: req.get('user-agent') || undefined,
        clientIp: req.ip,
      });

      res.status(201).json({
        success: true,
        count: normalized.bugs?.length ?? 0,
        message: 'Bug report submitted successfully',
      });
    } catch (error: any) {
      console.error('❌ [BugReportRouter] Failed to submit bug report:', error);
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to submit bug report',
      });
    }
  });

  router.get('/', async (req: Request, res: Response) => {
    try {
      if (process.env.NODE_ENV !== 'development') {
        return res.status(403).json({
          success: false,
          error: 'Bug report feed is only available in local development builds.',
        });
      }

      const userEmail = await resolveCurrentUserEmail();
      if (!isInternalAdminEmail(userEmail)) {
        return res.status(403).json({
          success: false,
          error: `Access restricted to ${INTERNAL_BUG_REPORT_EMAIL}.`,
        });
      }

      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const directionParam =
        typeof req.query.direction === 'string' && req.query.direction.toLowerCase() === 'after'
          ? 'after'
          : 'before';
      const limitParam = parseInt((req.query.limit as string) ?? '', 10);
      const limit = Number.isFinite(limitParam) ? limitParam : undefined;

      const { items, nextCursor } = await bugReportService.getBugReportFeed({
        limit,
        cursor,
        direction: directionParam,
      });

      res.json({
        success: true,
        bugs: items,
        nextCursor,
        total: items.length,
      });
    } catch (error: any) {
      console.error('❌ [BugReportRouter] Failed to load bug reports:', error);
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to load bug reports',
      });
    }
  });

  baseRouter.add404Handler();
  return router;
}
