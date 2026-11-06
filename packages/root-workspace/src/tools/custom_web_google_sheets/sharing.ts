import fs from 'node:fs';
import path from 'node:path';

export type SheetShareType = 'anyone' | 'user' | 'group' | 'domain';

export const resolveSheetShareType = (
  requestedType: unknown,
  emailAddress: string
): SheetShareType => {
  const normalized = typeof requestedType === 'string' ? requestedType.trim().toLowerCase() : '';
  if (!normalized) {
    if (emailAddress.trim()) return 'user';
    throw new Error('share_sheet requires an emailAddress or an explicit sharing type.');
  }
  if (
    normalized === 'user' ||
    normalized === 'group' ||
    normalized === 'domain' ||
    normalized === 'anyone'
  ) {
    return normalized;
  }
  throw new Error('share_sheet requires a valid sharing type.');
};

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const resolveSignedInRequesterEmail = (env: NodeJS.ProcessEnv = process.env): string => {
  const userDataPath = env.AGLIT_USER_DATA_PATH?.trim();
  const employeeId = env.AGLIT_EMPLOYEE_ID?.trim();
  const sessionId = env.AGLIT_SESSION_ID?.trim();
  if (!userDataPath || !employeeId || !sessionId) return '';
  if (!/^[a-zA-Z0-9_-]+$/.test(employeeId) || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
    return '';
  }
  try {
    const configPath = path.join(
      userDataPath,
      'agents',
      employeeId,
      'sessions',
      sessionId,
      'session-config.json'
    );
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      userInitiated?: unknown;
      remoteAuth?: { userEmail?: unknown };
      requestedByEmail?: unknown;
    };
    const authenticatedEmail =
      config.userInitiated === true && typeof config.remoteAuth?.userEmail === 'string'
        ? config.remoteAuth.userEmail
        : '';
    const delegatedRequesterEmail =
      typeof config.requestedByEmail === 'string' ? config.requestedByEmail : '';
    const email = (authenticatedEmail || delegatedRequesterEmail).trim().toLowerCase();
    return emailPattern.test(email) ? email : '';
  } catch {
    return '';
  }
};
