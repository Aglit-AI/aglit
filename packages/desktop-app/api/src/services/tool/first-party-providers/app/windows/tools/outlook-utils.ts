import { exec } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

const execAsync = promisify(exec);

type OutlookScriptResult<T> = {
  success: boolean;
  data?: T;
  error?: string;
};

const escapePowerShellSingleQuotes = (value: string): string => value.replace(/'/g, "''");

const extractJson = (stdout: string): string => {
  const lines = stdout
    .split(/\r?\n/g)
    .map(line => line.trim())
    .filter(Boolean);
  const lastLine = lines[lines.length - 1];
  if (!lastLine) {
    throw new Error('No output returned from Outlook script.');
  }
  return lastLine;
};

export async function runOutlookScript<T>(
  scriptBody: string,
  args?: Record<string, any>,
  timeoutMs = 15000
): Promise<OutlookScriptResult<T>> {
  const argsJson = JSON.stringify(args ?? {});
  const escapedArgs = escapePowerShellSingleQuotes(argsJson);
  const script = `
$ErrorActionPreference = 'Stop'
function Write-Json($obj) {
  $obj | ConvertTo-Json -Depth 8 -Compress
}
try {
  $args = ConvertFrom-Json '${escapedArgs}'
  $outlook = New-Object -ComObject Outlook.Application
  $namespace = $outlook.GetNamespace("MAPI")
  ${scriptBody}
} catch {
  Write-Json @{ success = $false; error = $_.Exception.Message }
}
`;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-outlook-'));
  const scriptPath = path.join(tempDir, 'outlook-tool.ps1');
  try {
    await fs.writeFile(scriptPath, script, 'utf8');
    const { stdout } = await execAsync(
      `powershell -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`,
      { timeout: timeoutMs, maxBuffer: 1024 * 1024 }
    );
    const jsonLine = extractJson(stdout);
    return JSON.parse(jsonLine) as OutlookScriptResult<T>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, error: message };
  } finally {
    try {
      await fs.unlink(scriptPath);
      await fs.rmdir(tempDir);
    } catch {
      // ignore cleanup errors
    }
  }
}
