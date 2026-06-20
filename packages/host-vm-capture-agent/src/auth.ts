import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

const toBuffer = (value: string): Buffer => Buffer.from(value, 'utf8');

const constantTimeEquals = (left: string, right: string): boolean => {
  const leftBuffer = toBuffer(left);
  const rightBuffer = toBuffer(right);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
};

export const isAuthorized = (req: IncomingMessage, token: string): boolean => {
  if (!token) {
    return true;
  }
  const header = req.headers.authorization;
  const bearer =
    typeof header === 'string' && header.toLowerCase().startsWith('bearer ')
      ? header.slice('bearer '.length).trim()
      : '';
  const custom = req.headers['x-aglit-host-vm-capture-token'];
  const customToken = Array.isArray(custom) ? custom[0] : custom;
  const candidate = bearer || (typeof customToken === 'string' ? customToken.trim() : '');
  return candidate.length > 0 && constantTimeEquals(candidate, token);
};
