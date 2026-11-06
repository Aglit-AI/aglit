import { uniqueNamesGenerator } from 'unique-names-generator';
import { GENERATED_EMPLOYEE_NAMES } from '../../../types/src/employee-persona-defaults';
import type { EmployeeVoiceGender } from '../../../types/src/realtime-voice-selection';

/** Generate once at computer creation and persist. Explicit voice settings always win. */
export function createCustomerEmployeeName(gender?: EmployeeVoiceGender): string {
  const selected = gender ?? (Math.random() < .5 ? 'masculine' : 'feminine');
  return uniqueNamesGenerator({ dictionaries: [[...GENERATED_EMPLOYEE_NAMES[selected]]], length: 1, style: 'capital' });
}
