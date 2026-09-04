import { ChildProcessWithoutNullStreams, spawn } from 'child_process';

type PendingCommand = {
  resolve: () => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
};

type BridgeResponse = {
  id?: string;
  ok?: boolean;
  error?: string;
};

const buildBridgeServerScript = (bootstrapScript: string): string => String.raw`
$ErrorActionPreference = 'Stop'
${bootstrapScript}

while (($line = [Console]::In.ReadLine()) -ne $null) {
  $requestId = $null
  try {
    $request = $line | ConvertFrom-Json
    $requestId = [string]$request.id
    $scriptText = [Text.Encoding]::UTF8.GetString(
      [Convert]::FromBase64String([string]$request.script)
    )
    & ([ScriptBlock]::Create($scriptText)) | Out-Null
    [Console]::Out.WriteLine((@{ id = $requestId; ok = $true } | ConvertTo-Json -Compress))
  } catch {
    [Console]::Out.WriteLine((@{
      id = $requestId
      ok = $false
      error = $_.Exception.GetType().FullName
    } | ConvertTo-Json -Compress))
  }
  [Console]::Out.Flush()
}
`;

/**
 * Keeps a single PowerShell process alive for latency-sensitive Windows input.
 * Commands are line-delimited and acknowledged individually so callers retain
 * deterministic ordering without paying PowerShell and Add-Type startup costs
 * for every click or key event.
 */
export class PersistentPowerShellInputBridge {
  private child: ChildProcessWithoutNullStreams | null = null;
  private commandCounter = 0;
  private stdoutBuffer = '';
  private readonly pending = new Map<string, PendingCommand>();
  private coalescedScript: string | null = null;
  private coalescedInFlight = false;

  constructor(
    private readonly executable: string,
    private readonly bootstrapScript: string,
    private readonly defaultTimeoutMs: number
  ) {}

  enqueueCoalesced(script: string, timeoutMs: number = this.defaultTimeoutMs): void {
    this.coalescedScript = script;
    if (this.coalescedInFlight) {
      return;
    }
    this.coalescedInFlight = true;
    void this.flushCoalesced(timeoutMs);
  }

  private async flushCoalesced(timeoutMs: number): Promise<void> {
    try {
      while (this.coalescedScript) {
        const next = this.coalescedScript;
        this.coalescedScript = null;
        try {
          await this.run(next, timeoutMs);
        } catch (error) {
          console.warn('[WindowsAutomation] Coalesced persistent input failed:', error);
          break;
        }
      }
    } finally {
      this.coalescedInFlight = false;
      if (this.coalescedScript) {
        this.enqueueCoalesced(this.coalescedScript, timeoutMs);
      }
    }
  }

  run(script: string, timeoutMs: number = this.defaultTimeoutMs): Promise<void> {
    const child = this.ensureChild();
    const id = String(++this.commandCounter);
    const encodedScript = Buffer.from(script, 'utf8').toString('base64');

    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const command = this.pending.get(id);
        if (!command) {
          return;
        }
        this.pending.delete(id);
        const error = new Error(
          `Persistent PowerShell input command timed out after ${timeoutMs}ms`
        );
        command.reject(error);
        this.stopChild(error);
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timeout });
      try {
        child.stdin.write(`${JSON.stringify({ id, script: encodedScript })}\n`, error => {
          if (error) {
            this.stopChild(error);
          }
        });
      } catch (error) {
        this.stopChild(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child) {
      return this.child;
    }

    const serverScript = buildBridgeServerScript(this.bootstrapScript);
    const encodedServer = Buffer.from(serverScript, 'utf16le').toString('base64');
    const child = spawn(
      this.executable,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encodedServer,
      ],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );

    this.child = child;
    this.stdoutBuffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => this.handleStdout(String(chunk)));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      const message = String(chunk).trim();
      if (message) {
        console.warn('[WindowsAutomation] Persistent PowerShell input emitted stderr', {
          bytes: Buffer.byteLength(message, 'utf8'),
        });
      }
    });
    child.once('error', error => this.stopChild(error));
    child.once('exit', (code, signal) => {
      if (this.child !== child) {
        return;
      }
      this.stopChild(
        new Error(
          `Persistent PowerShell input process exited (code=${String(code)}, signal=${String(signal)})`
        )
      );
    });
    child.unref();
    (child.stdin as { unref?: () => void }).unref?.();
    (child.stdout as { unref?: () => void }).unref?.();
    (child.stderr as { unref?: () => void }).unref?.();
    return child;
  }

  private handleStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    const lines = this.stdoutBuffer.split(/\r?\n/);
    this.stdoutBuffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      let response: BridgeResponse;
      try {
        response = JSON.parse(trimmed) as BridgeResponse;
      } catch {
        console.warn('[WindowsAutomation] Ignoring unexpected persistent PowerShell output', {
          bytes: Buffer.byteLength(trimmed, 'utf8'),
        });
        continue;
      }
      if (!response.id) {
        continue;
      }
      const command = this.pending.get(response.id);
      if (!command) {
        continue;
      }
      clearTimeout(command.timeout);
      this.pending.delete(response.id);
      if (response.ok) {
        command.resolve();
      } else {
        command.reject(new Error(response.error || 'Persistent PowerShell input command failed'));
      }
    }
  }

  private stopChild(error: Error): void {
    const child = this.child;
    this.child = null;
    this.stdoutBuffer = '';
    if (child && !child.killed) {
      child.kill();
    }
    for (const command of this.pending.values()) {
      clearTimeout(command.timeout);
      command.reject(error);
    }
    this.pending.clear();
  }
}
