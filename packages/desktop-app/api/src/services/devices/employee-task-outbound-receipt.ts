import type { EmployeeTaskReference } from './employee-task-dispatch';

export async function requireOutboundEmployeeTaskReference(
  readReference: () => Promise<EmployeeTaskReference>,
  employeeTaskId: string
): Promise<EmployeeTaskReference> {
  let reference: EmployeeTaskReference;
  try {
    reference = await readReference();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new Error(
      'The original manager outbound receipt is missing; employee task continuation is denied'
    );
  }
  if (reference.delegation?.employeeTaskId !== employeeTaskId || reference.peerCoordination) {
    throw new Error('The manager outbound receipt does not match the delegated task');
  }
  return reference;
}
