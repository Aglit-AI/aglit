import type { CodexHistoryBinding } from './codex-history.cjs';
export function resolveCodexEmployeeHome(scope: {
  employeeRoot: string;
  originalDeviceId: string;
  employeeId: string;
  accountNamespace: string;
  /** Issued by the original runtime's explicit owner plan, never public input. */
  admittedOriginalHomes?: readonly string[];
}, binding?: CodexHistoryBinding | null): Readonly<{
  codexDir: string;
  threadId?: string;
}>;
