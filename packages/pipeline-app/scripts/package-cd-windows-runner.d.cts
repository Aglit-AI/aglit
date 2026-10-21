export interface WindowsRunnerData {
  node: string;
  runner: string;
  config: string;
  cwd: string;
  path: string;
  log: string;
}
/** Construct the original task script; this does not invoke or authorize it. */
export function windowsRunner(data: WindowsRunnerData): string;
