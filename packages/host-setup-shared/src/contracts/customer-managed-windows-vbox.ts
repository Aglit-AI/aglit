import {createHash, createPublicKey} from 'node:crypto';

/** Protocol data only. Native protected custody and live runtime admission supply authority. */
export interface CustomerManagedWindowsVBoxEnrollment {
  kind: 'aglit-managed-windows-vbox-enrollment-v1';
  hostBinding: string;
  originalHostDns: string;
  runtimeSid: string;
  deviceId: string;
  devicePublicKey: string;
  publicKeyFingerprint: string;
  registrySha256: string;
  retiredEnrollmentSha256: string;
  originalVmId: string;
  originalVmName: string;
  restoreOperationId: string;
  installationId: string;
  /** Raw VirtualBox UUID; native VM name is aglit-<vmId>. */
  vmId: string;
  vmName: string;
  imageSha256: string;
  currentSha256: string;
  /** SHA-256 of sealed bytes, never a claim about decrypted provisioning state. */
  provisioningSha256: string;
  guestSid: string;
  guestHardwareId: string;
  enrollmentRevision: string;
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{64}$/;
const sid = /^S-1-5-21-(\d+-){3}\d+$/;
const fields = 'currentSha256,deviceId,devicePublicKey,enrollmentRevision,guestHardwareId,guestSid,hostBinding,imageSha256,installationId,kind,originalHostDns,originalVmId,originalVmName,provisioningSha256,publicKeyFingerprint,registrySha256,restoreOperationId,retiredEnrollmentSha256,runtimeSid,vmId,vmName';

/** Closed expected pins. Calling this parser never authenticates, restores or activates a device. */
export function parseCustomerManagedWindowsVBoxEnrollment(value: unknown): Readonly<CustomerManagedWindowsVBoxEnrollment> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== fields)
    throw Error('Closed native Windows managed adoption pins required');
  const v = value as Record<string, unknown>;
  if (Object.values(v).some(item => typeof item !== 'string') || v.kind !== 'aglit-managed-windows-vbox-enrollment-v1')
    throw Error('Closed native Windows managed adoption pins required');
  const record = v as unknown as CustomerManagedWindowsVBoxEnrollment;
  if (!/^customer-windows:[a-f0-9]{64}$/.test(record.hostBinding) ||
      record.originalHostDns.length > 253 || !/^[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net$/.test(record.originalHostDns) ||
      [record.runtimeSid, record.guestSid].some(item => item.length > 128 || !sid.test(item)) ||
      !/^[a-f0-9]{16}$/.test(record.deviceId) || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/.test(record.originalVmName) ||
      [record.originalVmId, record.restoreOperationId, record.installationId, record.vmId, record.guestHardwareId, record.enrollmentRevision].some(item => !uuid.test(item)) ||
      [record.publicKeyFingerprint, record.registrySha256, record.retiredEnrollmentSha256, record.imageSha256, record.currentSha256, record.provisioningSha256].some(item => !sha.test(item)) ||
      record.vmName !== 'aglit-' + record.vmId || record.guestHardwareId !== record.vmId || record.originalVmId === record.vmId ||
      record.devicePublicKey.length < 256 || record.devicePublicKey.length > 8192 ||
      !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(record.devicePublicKey))
    throw Error('Exact original host and native guest pins required');
  try {
    const key = createPublicKey(record.devicePublicKey);
    const der = key.export({type: 'spki', format: 'der'});
    const suppliedDer = Buffer.from(record.devicePublicKey.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64');
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
        !der.equals(suppliedDer) || createHash('sha256').update(der).digest('hex') !== record.publicKeyFingerprint)
      throw Error();
  } catch { throw Error('Registered RSA SPKI identity required'); }
  return Object.freeze({...record});
}
