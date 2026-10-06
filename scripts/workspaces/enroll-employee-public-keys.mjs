import { createPublicKey } from 'node:crypto';

/** Build-time enrollment from the reviewed device registry into installed workspace metadata.
 * This is never called with a request body or a remotely supplied key.
 */
export function enrollEmployeePublicKeys(assignments, registry) {
  const devices = new Set();
  const employees = new Set();
  const keys = new Set();
  return assignments.map(assignment => {
    const id = assignment.primaryLaptopDeviceId;
    if (!id || devices.has(id) || !assignment.employeeId || employees.has(assignment.employeeId)) {
      throw new Error('Employee team identities must be unique');
    }
    devices.add(id);
    employees.add(assignment.employeeId);
    const matches = registry.filter(entry => entry.deviceId === id);
    if (matches.length !== 1) throw new Error('Employee device must have one registered identity');
    const entry = matches[0];
    const { primaryLaptopPublicKey: ignored, ...metadata } = assignment;
    if (entry.remoteAccess?.enabled === false) return metadata;
    const key = createPublicKey(entry.deviceIdentity?.publicKey ?? '');
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) {
      throw new Error('Employee device requires an RSA signing key of at least 2048 bits');
    }
    const publicKey = key.export({ type: 'spki', format: 'pem' }).toString();
    if (keys.has(publicKey)) throw new Error('Employee devices must have distinct keys');
    keys.add(publicKey);
    return { ...metadata, primaryLaptopPublicKey: publicKey };
  });
}
