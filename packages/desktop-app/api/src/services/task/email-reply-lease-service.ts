import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const EMAIL_REPLY_LEASE_SECRET_FILENAME = 'email-reply-lease-secret.bin';

export interface EmailReplyLeasePayload {
  sessionId: string;
  threadId: string;
  deviceId: string;
  version: number;
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toBase64UrlBuffer(value: Buffer): string {
  return value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string): Buffer {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${padding}`, 'base64');
}

export class EmailReplyLeaseService {
  constructor(private readonly userDataPath: string) {}

  public createReplyLeaseToken(payload: EmailReplyLeasePayload): string | undefined {
    const secret = this.getReplyLeaseSigningSecret();
    if (!secret) {
      return undefined;
    }

    const encodedPayload = toBase64UrlBuffer(Buffer.from(JSON.stringify(payload), 'utf8'));
    const signature = crypto.createHmac('sha256', secret).update(encodedPayload).digest();
    return `${encodedPayload}.${toBase64UrlBuffer(signature)}`;
  }

  public parseReplyLeaseToken(token: string): EmailReplyLeasePayload | null {
    const [encodedPayload, encodedSignature] = token.split('.');
    if (!encodedPayload || !encodedSignature) {
      return null;
    }

    const secret = this.getReplyLeaseSigningSecret();
    if (!secret) {
      return null;
    }

    const expectedSignature = crypto.createHmac('sha256', secret).update(encodedPayload).digest();
    const actualSignature = fromBase64Url(encodedSignature);
    if (
      expectedSignature.length !== actualSignature.length ||
      !crypto.timingSafeEqual(expectedSignature, actualSignature)
    ) {
      return null;
    }

    try {
      const payload = JSON.parse(
        fromBase64Url(encodedPayload).toString('utf8')
      ) as Partial<EmailReplyLeasePayload>;
      const sessionId = toNonEmptyString(payload.sessionId);
      const threadId = toNonEmptyString(payload.threadId);
      const deviceId = toNonEmptyString(payload.deviceId);
      const version =
        typeof payload.version === 'number' && Number.isFinite(payload.version)
          ? payload.version
          : NaN;
      if (!sessionId || !threadId || !deviceId || !Number.isFinite(version)) {
        return null;
      }
      return {
        sessionId,
        threadId,
        deviceId,
        version,
      };
    } catch {
      return null;
    }
  }

  public validateReplyLease(input: {
    ownerDeviceId?: string | null;
    replyLeaseToken?: string | null;
    replyLeaseVersion?: number | null;
    currentDeviceId: string;
    sessionId: string;
    threadId: string;
  }): string | null {
    const ownerDeviceId = toNonEmptyString(input.ownerDeviceId);
    const replyLeaseToken = toNonEmptyString(input.replyLeaseToken);
    const replyLeaseVersion =
      typeof input.replyLeaseVersion === 'number' && Number.isFinite(input.replyLeaseVersion)
        ? input.replyLeaseVersion
        : 1;

    if (!ownerDeviceId || !replyLeaseToken) {
      return null;
    }

    if (ownerDeviceId !== input.currentDeviceId) {
      return `Reply lease is owned by device ${ownerDeviceId}, not ${input.currentDeviceId}.`;
    }

    const payload = this.parseReplyLeaseToken(replyLeaseToken);
    if (!payload) {
      return 'Reply lease token is invalid.';
    }
    if (payload.sessionId !== input.sessionId) {
      return `Reply lease session mismatch: expected ${input.sessionId}, got ${payload.sessionId}.`;
    }
    if (payload.threadId !== input.threadId) {
      return `Reply lease thread mismatch: expected ${input.threadId}, got ${payload.threadId}.`;
    }
    if (payload.deviceId !== input.currentDeviceId) {
      return `Reply lease device mismatch: expected ${input.currentDeviceId}, got ${payload.deviceId}.`;
    }
    if (payload.version !== replyLeaseVersion) {
      return `Reply lease version mismatch: expected ${replyLeaseVersion}, got ${payload.version}.`;
    }
    return null;
  }

  private getReplyLeaseSigningSecret(): Buffer | null {
    const secretPath = this.resolveReplyLeaseSecretPath();
    if (!secretPath) {
      return null;
    }

    try {
      if (fs.existsSync(secretPath)) {
        return fs.readFileSync(secretPath);
      }

      fs.mkdirSync(path.dirname(secretPath), { recursive: true });
      const secret = crypto.randomBytes(32);
      fs.writeFileSync(secretPath, secret);
      return secret;
    } catch {
      return null;
    }
  }

  private resolveReplyLeaseSecretPath(): string | null {
    const normalized = toNonEmptyString(this.userDataPath);
    if (!normalized) {
      return null;
    }
    return path.join(normalized, 'security', EMAIL_REPLY_LEASE_SECRET_FILENAME);
  }
}
