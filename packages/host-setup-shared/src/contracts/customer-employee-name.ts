import { names, uniqueNamesGenerator } from 'unique-names-generator';

/** Generate only when creating a computer; persist the result with its name. */
export function createCustomerEmployeeName(): string {
  return uniqueNamesGenerator({ dictionaries: [names], length: 1, style: 'capital' });
}
