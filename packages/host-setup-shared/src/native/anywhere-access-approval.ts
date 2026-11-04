import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export const ANYWHERE_ACCESS_APPROVAL_HEADER = 'x-aglit-local-settings-approval';
export function anywhereAccessChange(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid Anywhere Access change');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(key => !['enableAnywhereAccess', 'requireTwoFactor'].includes(key)) ||
    typeof body.enableAnywhereAccess !== 'boolean' ||
    body.requireTwoFactor !== undefined && typeof body.requireTwoFactor !== 'boolean')
    throw Error('Invalid Anywhere Access change');
  return JSON.stringify([body.enableAnywhereAccess, body.requireTwoFactor ?? null]);
}
const mac = (secret: string, record: string) => createHmac('sha256', secret)
  .update('aglit-anywhere-access-os-approval-v1\n' + record).digest('hex');
export function createAnywhereAccessApproval(secret: string, body: unknown): string {
  const record = JSON.stringify([Date.now(), randomUUID(), createHash('sha256').update(anywhereAccessChange(body)).digest('hex')]);
  return Buffer.from(record).toString('base64url') + '.' + mac(secret, record);
}
export function readAnywhereAccessApproval(secret: string, header: unknown) {
  if (typeof header !== 'string' || header.length > 512 || !/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(header))
    throw Error('Fresh local OS authentication required');
  const [encoded, signature] = header.split('.');
  const record = Buffer.from(encoded, 'base64url').toString();
  if (Buffer.from(record).toString('base64url') !== encoded ||
    !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(mac(secret, record), 'hex')))
    throw Error('Invalid local OS approval');
  const fields = JSON.parse(record);
  if (!Array.isArray(fields) || fields.length !== 3 || !Number.isSafeInteger(fields[0]) ||
    fields[0] > Date.now() + 5000 || Date.now() - fields[0] > 60000 ||
    typeof fields[1] !== 'string' || !/^[a-f0-9-]{36}$/.test(fields[1]) ||
    typeof fields[2] !== 'string' || !/^[a-f0-9]{64}$/.test(fields[2])) throw Error('Expired local OS approval');
  return { timestamp: fields[0] as number, nonce: fields[1] as string, bodyHash: fields[2] as string, record };
}
/** Called only inside the original Host proxy after its own native token is verified. */
export function forwardAnywhereAccessApproval(hostSecret: string, guestSecret: string, header: unknown): string {
  const { record } = readAnywhereAccessApproval(hostSecret, header);
  return Buffer.from(record).toString('base64url') + '.' + mac(guestSecret, record);
}
export function verifyAnywhereAccessApproval(secret: string, body: unknown, header: unknown) {
  const approval = readAnywhereAccessApproval(secret, header);
  if (approval.bodyHash !== createHash('sha256').update(anywhereAccessChange(body)).digest('hex'))
    throw Error('Anywhere Access change does not match OS approval');
  return approval;
}
