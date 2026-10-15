#!/usr/bin/env -S npx ts-node
import { spawn, execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

type VmAction = 'create' | 'stop' | 'delete' | 'sleep' | 'wakeup' | 'run_terminal';
type VmOsType = 'windows' | 'linux' | 'macos';
type VmProviderId = 'windows-hyperv' | 'macos-tart';

type VmToolInput = {
  action: VmAction;
  osType?: VmOsType;
  provider?: VmProviderId;
  vmName?: string;
  sourceImagePath?: string;
  imageStoreDir?: string;
  differencingDiskPath?: string;
  memoryStartupBytes?: number;
  minimumMemoryBytes?: number;
  maximumMemoryBytes?: number;
  processorCount?: number;
  switchName?: string;
  generation?: number;
  deleteDisks?: boolean;
  username?: string;
  password?: string;
  command?: string;
  timeoutMs?: number;
};

type VmToolOutput = {
  success: boolean;
  action?: VmAction;
  osType?: VmOsType;
  provider?: string;
  platform?: string;
  vmName?: string;
  state?: string;
  status?: string;
  diskPath?: string;
  message?: string;
  error?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  remoteComputerName?: string | null;
  remoteUserName?: string | null;
  remoteIsAdmin?: boolean | null;
};

type RequiredVmNameInput = VmToolInput & { vmName: string };
type RequiredCreateInput = RequiredVmNameInput & {
  sourceImagePath: string;
};
type RequiredWindowsCreateInput = RequiredCreateInput & {
  sourceImagePath: string;
  imageStoreDir: string;
  differencingDiskPath: string;
  memoryStartupBytes: number;
  minimumMemoryBytes: number;
  maximumMemoryBytes: number;
  processorCount: number;
  switchName: string;
  generation: number;
};
type ResolvedVmContext = {
  osType: VmOsType;
  providerId: VmProviderId;
  provider: VmProvider;
};
type RequiredRunTerminalInput = RequiredVmNameInput & {
  username: string;
  password: string;
  command: string;
  timeoutMs: number;
};
type VmProvider = {
  id: VmProviderId;
  osType: VmOsType;
  create(input: RequiredCreateInput): Promise<VmToolOutput>;
  stop(input: RequiredVmNameInput): Promise<VmToolOutput>;
  delete(input: RequiredVmNameInput & { deleteDisks: boolean }): Promise<VmToolOutput>;
  sleep(input: RequiredVmNameInput): Promise<VmToolOutput>;
  wakeup(input: RequiredVmNameInput): Promise<VmToolOutput>;
  runTerminal(input: RequiredRunTerminalInput): Promise<VmToolOutput>;
};

const execFileAsync = promisify(execFile);
const POWERSHELL = 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const TART = 'tart';
const TART_VM_DIR = path.join(homedir(), '.tart', 'vms');
const DEFAULT_IMAGE_STORE_DIR = path.join(homedir(), 'Projects', 'aglit-windows-images');
const DEFAULT_SWITCH_NAME = 'Default Switch';
const DEFAULT_MEMORY_STARTUP_BYTES = 8 * 1024 * 1024 * 1024;
const DEFAULT_MINIMUM_MEMORY_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_MAXIMUM_MEMORY_BYTES = 12 * 1024 * 1024 * 1024;
const DEFAULT_PROCESSOR_COUNT = 4;
const DEFAULT_GENERATION = 2;
const DEFAULT_TERMINAL_TIMEOUT_MS = 30_000;

const escapePs = (value: string): string => value.replace(/'/g, "''");
const encodeUtf8ToBase64 = (value: string): string => Buffer.from(value, 'utf8').toString('base64');

const parseInput = (): VmToolInput => {
  const raw = process.argv[2] ?? process.env.P1_VM_INPUT;
  if (!raw) {
    throw new Error('Missing JSON input. Provide argv[2] or P1_VM_INPUT.');
  }

  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const action = typeof parsed.action === 'string' ? parsed.action.trim() : '';
  if (!['create', 'stop', 'delete', 'sleep', 'wakeup', 'run_terminal'].includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const asString = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
  const asNumber = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const asBoolean = (value: unknown): boolean | undefined =>
    typeof value === 'boolean' ? value : undefined;

  return {
    action: action as VmAction,
    osType: asString(parsed.osType) as VmOsType | undefined,
    provider: asString(parsed.provider) as VmProviderId | undefined,
    vmName: asString(parsed.vmName),
    sourceImagePath: asString(parsed.sourceImagePath),
    imageStoreDir: asString(parsed.imageStoreDir),
    differencingDiskPath: asString(parsed.differencingDiskPath),
    memoryStartupBytes: asNumber(parsed.memoryStartupBytes),
    minimumMemoryBytes: asNumber(parsed.minimumMemoryBytes),
    maximumMemoryBytes: asNumber(parsed.maximumMemoryBytes),
    processorCount: asNumber(parsed.processorCount),
    switchName: asString(parsed.switchName),
    generation: asNumber(parsed.generation),
    deleteDisks: asBoolean(parsed.deleteDisks),
    username: asString(parsed.username),
    password: asString(parsed.password),
    command: asString(parsed.command),
    timeoutMs: asNumber(parsed.timeoutMs),
  };
};

const resolveDefaultOsType = (): VmOsType => {
  switch (process.platform) {
    case 'win32':
      return 'windows';
    case 'darwin':
      return 'macos';
    default:
      return 'linux';
  }
};

const requireVmName = (input: VmToolInput): RequiredVmNameInput => {
  if (!input.vmName) {
    throw new Error('vmName is required.');
  }
  return { ...input, vmName: input.vmName };
};

const requireCreateInput = (input: VmToolInput): RequiredCreateInput => {
  const withName = requireVmName(input);
  if (!withName.sourceImagePath) {
    throw new Error('sourceImagePath is required for create.');
  }
  return {
    ...withName,
    sourceImagePath: withName.sourceImagePath,
  };
};

const requireWindowsCreateInput = (input: RequiredCreateInput): RequiredWindowsCreateInput => {
  const withName = input;
  const imageStoreDir = withName.imageStoreDir || DEFAULT_IMAGE_STORE_DIR;
  const differencingDiskPath =
    withName.differencingDiskPath || `${imageStoreDir}\\${withName.vmName}.vhdx`;

  return {
    ...withName,
    imageStoreDir,
    differencingDiskPath,
    memoryStartupBytes: withName.memoryStartupBytes ?? DEFAULT_MEMORY_STARTUP_BYTES,
    minimumMemoryBytes: withName.minimumMemoryBytes ?? DEFAULT_MINIMUM_MEMORY_BYTES,
    maximumMemoryBytes: withName.maximumMemoryBytes ?? DEFAULT_MAXIMUM_MEMORY_BYTES,
    processorCount: withName.processorCount ?? DEFAULT_PROCESSOR_COUNT,
    switchName: withName.switchName ?? DEFAULT_SWITCH_NAME,
    generation: withName.generation ?? DEFAULT_GENERATION,
  };
};

const requireRunTerminalInput = (input: VmToolInput): RequiredRunTerminalInput => {
  const withName = requireVmName(input);
  if (!withName.username) {
    throw new Error('username is required for run_terminal.');
  }
  if (!withName.password) {
    throw new Error('password is required for run_terminal.');
  }
  if (!withName.command) {
    throw new Error('command is required for run_terminal.');
  }

  return {
    ...withName,
    username: withName.username,
    password: withName.password,
    command: withName.command,
    timeoutMs: withName.timeoutMs ?? DEFAULT_TERMINAL_TIMEOUT_MS,
  };
};

const sleep = async (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

type SpawnResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

const spawnAndCapture = async (
  command: string,
  args: string[],
  timeoutMs?: number
): Promise<SpawnResult> =>
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let timeoutHandle: NodeJS.Timeout | undefined;

    if (timeoutMs && timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
    }

    child.stdout.on('data', (chunk: Buffer | string) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.on('error', error => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
      reject(error);
    });
    child.on('close', exitCode => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }

      const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();

      if (timedOut) {
        reject(new Error(`Command timed out after ${timeoutMs}ms.`));
        return;
      }

      resolve({
        stdout,
        stderr,
        exitCode: typeof exitCode === 'number' ? exitCode : 1,
      });
    });
  });

const runPsJson = async (script: string, timeoutMs?: number): Promise<VmToolOutput> => {
  const { stdout, stderr } = await execFileAsync(
    POWERSHELL,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference='Stop'; Import-Module Hyper-V -ErrorAction Stop; ${script}`,
    ],
    { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: timeoutMs }
  );

  if (stderr && stderr.trim().length > 0) {
    throw new Error(stderr.trim());
  }

  return JSON.parse(stdout.trim()) as VmToolOutput;
};

const runTart = async (args: string[]): Promise<string> => {
  const { stdout, stderr } = await execFileAsync(TART, args, {
    maxBuffer: 8 * 1024 * 1024,
  });

  if (stderr && stderr.trim().length > 0) {
    throw new Error(stderr.trim());
  }

  return stdout.trim();
};

type TartVmInfo = {
  Disk?: number;
  DiskFormat?: string;
  Display?: string;
  Memory?: number;
  OS?: string;
  Running?: boolean;
  Size?: string | number;
  State?: string;
};

const getTartVmInfo = async (vmName: string): Promise<TartVmInfo> => {
  const stdout = await runTart(['get', vmName, '--format', 'json']);
  return JSON.parse(stdout) as TartVmInfo;
};

const getTartDiskPath = async (vmName: string): Promise<string | undefined> => {
  try {
    return await realpath(path.join(TART_VM_DIR, vmName));
  } catch {
    return undefined;
  }
};

const buildTartOutput = async (
  action: VmAction,
  vmName: string,
  message: string,
  info?: TartVmInfo,
  overrides?: Partial<VmToolOutput>
): Promise<VmToolOutput> => {
  const resolvedInfo = info ?? (await getTartVmInfo(vmName));
  const diskPath = overrides?.diskPath ?? (await getTartDiskPath(vmName));
  return {
    success: true,
    action,
    osType: 'macos',
    provider: 'macos-tart',
    platform: process.platform,
    vmName,
    state: overrides?.state ?? resolvedInfo.State ?? (resolvedInfo.Running ? 'running' : 'stopped'),
    status: overrides?.status ?? (resolvedInfo.Running ? 'Running' : resolvedInfo.State),
    diskPath,
    message,
  };
};

const waitForTartState = async (
  vmName: string,
  matcher: (info: TartVmInfo) => boolean,
  timeoutMs = 30_000
): Promise<TartVmInfo> => {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const info = await getTartVmInfo(vmName);
      if (matcher(info)) {
        return info;
      }
    } catch (error) {
      if (Date.now() - startedAt >= timeoutMs) {
        throw error;
      }
    }
    await sleep(1_000);
  }

  throw new Error(`Timed out waiting for Tart VM "${vmName}" state transition.`);
};

const createWindowsHyperVVm = async (input: RequiredCreateInput): Promise<VmToolOutput> =>
  createWindowsHyperVVmFromResolvedInput(requireWindowsCreateInput(input));

const createWindowsHyperVVmFromResolvedInput = async (
  input: RequiredWindowsCreateInput
): Promise<VmToolOutput> =>
  runPsJson(`
$vmName='${escapePs(input.vmName)}'
$sourceImagePath='${escapePs(input.sourceImagePath)}'
$imageStoreDir='${escapePs(input.imageStoreDir)}'
$diskPath='${escapePs(input.differencingDiskPath)}'
if (Get-VM -Name $vmName -ErrorAction SilentlyContinue) { throw "VM '$vmName' already exists." }
if (-not (Test-Path $sourceImagePath)) { throw "sourceImagePath not found: $sourceImagePath" }
New-Item -ItemType Directory -Path $imageStoreDir -Force | Out-Null
if (Test-Path $diskPath) { throw "Target disk already exists: $diskPath" }
New-VHD -Path $diskPath -ParentPath $sourceImagePath -Differencing | Out-Null
New-VM -Name $vmName -Generation ${input.generation} -MemoryStartupBytes ${input.memoryStartupBytes} -VHDPath $diskPath -SwitchName '${escapePs(input.switchName)}' | Out-Null
Set-VM -Name $vmName -AutomaticCheckpointsEnabled $false | Out-Null
Set-VMMemory -VMName $vmName -DynamicMemoryEnabled $true -MinimumBytes ${input.minimumMemoryBytes} -StartupBytes ${input.memoryStartupBytes} -MaximumBytes ${input.maximumMemoryBytes} | Out-Null
Set-VMProcessor -VMName $vmName -Count ${input.processorCount} | Out-Null
Set-VMFirmware -VMName $vmName -EnableSecureBoot On -SecureBootTemplate MicrosoftWindows | Out-Null
$vm = Get-VM -Name $vmName
[pscustomobject]@{
  success=$true; action='create'; osType='windows'; provider='windows-hyperv'; platform='win32'; vmName=$vm.Name; state=$vm.State.ToString(); status=$vm.Status; diskPath=$diskPath; message='VM created.'
} | ConvertTo-Json -Compress
`);

const stopWindowsHyperVVm = async (input: RequiredVmNameInput): Promise<VmToolOutput> =>
  runPsJson(`
$vmName='${escapePs(input.vmName)}'
Stop-VM -Name $vmName -TurnOff -Force | Out-Null
$vm = Get-VM -Name $vmName
[pscustomobject]@{
  success=$true; action='stop'; osType='windows'; provider='windows-hyperv'; platform='win32'; vmName=$vm.Name; state=$vm.State.ToString(); status=$vm.Status; message='VM stopped.'
} | ConvertTo-Json -Compress
`);

const deleteWindowsHyperVVm = async (
  input: RequiredVmNameInput & { deleteDisks: boolean }
): Promise<VmToolOutput> =>
  runPsJson(`
$vmName='${escapePs(input.vmName)}'
$deleteDisks=[System.Convert]::ToBoolean('${input.deleteDisks}')
$diskPaths=@()
Get-VMHardDiskDrive -VMName $vmName -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Path) { $diskPaths += $_.Path } }
$vm = Get-VM -Name $vmName -ErrorAction Stop
if ($vm.State -ne 'Off') { Stop-VM -Name $vmName -TurnOff -Force | Out-Null }
Remove-VM -Name $vmName -Force
if ($deleteDisks) { foreach ($path in $diskPaths) { if (Test-Path $path) { Remove-Item -LiteralPath $path -Force } } }
[pscustomobject]@{
  success=$true; action='delete'; osType='windows'; provider='windows-hyperv'; platform='win32'; vmName=$vmName; state='Deleted'; status=if ($deleteDisks) { 'DeletedWithDisks' } else { 'Deleted' }; message=if ($deleteDisks) { 'VM and disks deleted.' } else { 'VM deleted.' }
} | ConvertTo-Json -Compress
`);

const sleepWindowsHyperVVm = async (input: RequiredVmNameInput): Promise<VmToolOutput> =>
  runPsJson(`
$vmName='${escapePs(input.vmName)}'
Save-VM -Name $vmName | Out-Null
$vm = Get-VM -Name $vmName
[pscustomobject]@{
  success=$true; action='sleep'; osType='windows'; provider='windows-hyperv'; platform='win32'; vmName=$vm.Name; state=$vm.State.ToString(); status=$vm.Status; message='VM saved.'
} | ConvertTo-Json -Compress
`);

const wakeWindowsHyperVVm = async (input: RequiredVmNameInput): Promise<VmToolOutput> =>
  runPsJson(`
$vmName='${escapePs(input.vmName)}'
Start-VM -Name $vmName | Out-Null
$vm = Get-VM -Name $vmName
[pscustomobject]@{
  success=$true; action='wakeup'; osType='windows'; provider='windows-hyperv'; platform='win32'; vmName=$vm.Name; state=$vm.State.ToString(); status=$vm.Status; message='VM started.'
} | ConvertTo-Json -Compress
`);

const runWindowsHyperVTerminal = async (input: RequiredRunTerminalInput): Promise<VmToolOutput> => {
  const encodedCommand = encodeUtf8ToBase64(input.command);
  return await runPsJson(
    `
$vmName='${escapePs(input.vmName)}'
$username='${escapePs(input.username)}'
$password='${escapePs(input.password)}'
$encodedCommand='${encodedCommand}'
$commandText=[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($encodedCommand))
$securePassword=ConvertTo-SecureString $password -AsPlainText -Force
$credential=New-Object System.Management.Automation.PSCredential($username, $securePassword)
$result=$null
try {
  $remoteResult = Invoke-Command -VMName $vmName -Credential $credential -ErrorAction Stop -ArgumentList @($commandText) -ScriptBlock {
    param([string]$CommandText)
    $ErrorActionPreference='Stop'
    $global:LASTEXITCODE = 0
    try {
      $output = & ([ScriptBlock]::Create($CommandText)) 2>&1 | ForEach-Object {
        if ($_ -is [System.Management.Automation.ErrorRecord]) {
          $_.ToString()
        } else {
          ($_ | Out-String).TrimEnd()
        }
      }
      [pscustomobject]@{
        success=$true
        stdout=(($output | Where-Object { $_ -ne $null -and $_ -ne '' }) -join [Environment]::NewLine)
        stderr=''
        exitCode=if ($global:LASTEXITCODE -is [int]) { $global:LASTEXITCODE } else { 0 }
        remoteComputerName=$env:COMPUTERNAME
        remoteUserName=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        remoteIsAdmin=([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        message='VM terminal command completed.'
      }
    } catch {
      [pscustomobject]@{
        success=$false
        stdout=''
        stderr=($_ | Out-String).Trim()
        exitCode=if ($global:LASTEXITCODE -is [int] -and $global:LASTEXITCODE -ne 0) { $global:LASTEXITCODE } else { 1 }
        remoteComputerName=$env:COMPUTERNAME
        remoteUserName=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        remoteIsAdmin=([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        error='Remote terminal command failed.'
      }
    }
  }
  $stdoutText = if ($null -ne $remoteResult.stdout) { [string]$remoteResult.stdout } else { '' }
  $stderrText = if ($null -ne $remoteResult.stderr) { [string]$remoteResult.stderr } else { '' }
  $exitCodeValue = if ($null -ne $remoteResult.exitCode) { [int]$remoteResult.exitCode } else { 0 }
  $errorText = if ($null -ne $remoteResult.error) { [string]$remoteResult.error } else { 'Remote terminal command failed.' }
  $result = [pscustomobject]@{
    success=[bool]$remoteResult.success
    action='run_terminal'
    osType='windows'
    provider='windows-hyperv'
    platform='win32'
    vmName=$vmName
    stdout=$stdoutText
    stderr=$stderrText
    exitCode=$exitCodeValue
    remoteComputerName=$remoteResult.remoteComputerName
    remoteUserName=$remoteResult.remoteUserName
    remoteIsAdmin=$remoteResult.remoteIsAdmin
    message=if ($remoteResult.success) { 'VM terminal command completed.' } else { $errorText }
    error=if ($remoteResult.success) { $null } else { $errorText }
  }
} catch {
  $result = [pscustomobject]@{
    success=$false
    action='run_terminal'
    osType='windows'
    provider='windows-hyperv'
    platform='win32'
    vmName=$vmName
    stdout=''
    stderr=($_ | Out-String).Trim()
    exitCode=1
    remoteComputerName=$null
    remoteUserName=$null
    remoteIsAdmin=$null
    error='VM terminal connection failed.'
  }
}
$result | ConvertTo-Json -Depth 6 -Compress
`,
    input.timeoutMs
  );
};

const createMacosTartVm = async (input: RequiredCreateInput): Promise<VmToolOutput> => {
  await runTart(['clone', input.sourceImagePath, input.vmName]);
  return buildTartOutput('create', input.vmName, 'VM cloned from Tart source image.');
};

const stopMacosTartVm = async (input: RequiredVmNameInput): Promise<VmToolOutput> => {
  await runTart(['stop', input.vmName]);
  const info = await waitForTartState(input.vmName, vm => vm.Running === false);
  return buildTartOutput('stop', input.vmName, 'VM stopped.', info);
};

const deleteMacosTartVm = async (
  input: RequiredVmNameInput & { deleteDisks: boolean }
): Promise<VmToolOutput> => {
  const diskPath = await getTartDiskPath(input.vmName);
  await runTart(['delete', input.vmName]);
  return {
    success: true,
    action: 'delete',
    osType: 'macos',
    provider: 'macos-tart',
    platform: process.platform,
    vmName: input.vmName,
    state: 'Deleted',
    status: input.deleteDisks ? 'DeletedWithDisks' : 'Deleted',
    diskPath,
    message: 'VM deleted.',
  };
};

const sleepMacosTartVm = async (input: RequiredVmNameInput): Promise<VmToolOutput> => {
  await runTart(['suspend', input.vmName]);
  const info = await waitForTartState(
    input.vmName,
    vm => typeof vm.State === 'string' && vm.State.toLowerCase() === 'suspended'
  );
  return buildTartOutput('sleep', input.vmName, 'VM suspended.', info, { status: 'Suspended' });
};

const wakeMacosTartVm = async (input: RequiredVmNameInput): Promise<VmToolOutput> => {
  const child = spawn(TART, ['run', '--no-graphics', '--suspendable', input.vmName], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  const info = await waitForTartState(input.vmName, vm => vm.Running === true);
  return buildTartOutput('wakeup', input.vmName, 'VM started.', info);
};

const runMacosTartTerminal = async (_input: RequiredRunTerminalInput): Promise<VmToolOutput> => {
  const metadataCommand =
    'printf \'__AGLIT_REMOTE_USER__%s\\n\' "$(whoami)"; ' +
    'printf \'__AGLIT_REMOTE_HOST__%s\\n\' "$(scutil --get ComputerName 2>/dev/null || hostname)"; ' +
    "if id -Gn \"$(whoami)\" 2>/dev/null | tr ' ' '\\n' | grep -qx admin; then printf '__AGLIT_REMOTE_IS_ADMIN__true\\n'; else printf '__AGLIT_REMOTE_IS_ADMIN__false\\n'; fi";
  const shellCommand = `${_input.command}; __aglit_exit_code=$?; ${metadataCommand}; exit $__aglit_exit_code`;
  const result = await spawnAndCapture(
    TART,
    ['exec', _input.vmName, '/bin/sh', '-lc', shellCommand],
    _input.timeoutMs
  );

  const stdoutLines = result.stdout.length > 0 ? result.stdout.split('\n') : [];
  let remoteUserName: string | null = null;
  let remoteComputerName: string | null = null;
  let remoteIsAdmin: boolean | null = null;
  const filteredStdoutLines: string[] = [];

  for (const line of stdoutLines) {
    if (line.startsWith('__AGLIT_REMOTE_USER__')) {
      remoteUserName = line.slice('__AGLIT_REMOTE_USER__'.length).trim() || null;
      continue;
    }
    if (line.startsWith('__AGLIT_REMOTE_HOST__')) {
      remoteComputerName = line.slice('__AGLIT_REMOTE_HOST__'.length).trim() || null;
      continue;
    }
    if (line.startsWith('__AGLIT_REMOTE_IS_ADMIN__')) {
      remoteIsAdmin = line.slice('__AGLIT_REMOTE_IS_ADMIN__'.length).trim() === 'true';
      continue;
    }
    filteredStdoutLines.push(line);
  }

  const success = result.exitCode === 0;
  return {
    success,
    action: 'run_terminal',
    osType: 'macos',
    provider: 'macos-tart',
    platform: process.platform,
    vmName: _input.vmName,
    stdout: filteredStdoutLines.join('\n').trim(),
    stderr: result.stderr,
    exitCode: result.exitCode,
    remoteComputerName,
    remoteUserName,
    remoteIsAdmin,
    message: success ? 'VM terminal command completed.' : 'Remote terminal command failed.',
    error: success ? undefined : 'Remote terminal command failed.',
  };
};

const WINDOWS_HYPERV_PROVIDER: VmProvider = {
  id: 'windows-hyperv',
  osType: 'windows',
  create: createWindowsHyperVVm,
  stop: stopWindowsHyperVVm,
  delete: deleteWindowsHyperVVm,
  sleep: sleepWindowsHyperVVm,
  wakeup: wakeWindowsHyperVVm,
  runTerminal: runWindowsHyperVTerminal,
};

const MACOS_TART_PROVIDER: VmProvider = {
  id: 'macos-tart',
  osType: 'macos',
  create: createMacosTartVm,
  stop: stopMacosTartVm,
  delete: deleteMacosTartVm,
  sleep: sleepMacosTartVm,
  wakeup: wakeMacosTartVm,
  runTerminal: runMacosTartTerminal,
};

const PROVIDERS: Record<VmProviderId, VmProvider> = {
  'windows-hyperv': WINDOWS_HYPERV_PROVIDER,
  'macos-tart': MACOS_TART_PROVIDER,
};

const resolveProvider = (input: VmToolInput): ResolvedVmContext => {
  const osType = input.osType ?? resolveDefaultOsType();
  if (input.provider) {
    const provider = PROVIDERS[input.provider];
    if (!provider) {
      throw new Error(`Unsupported provider "${input.provider}".`);
    }
    if (provider.osType !== osType) {
      throw new Error(`Provider "${input.provider}" does not support osType "${osType}".`);
    }
    return { osType, providerId: provider.id, provider };
  }

  switch (osType) {
    case 'windows':
      return { osType, providerId: WINDOWS_HYPERV_PROVIDER.id, provider: WINDOWS_HYPERV_PROVIDER };
    case 'macos':
      return { osType, providerId: MACOS_TART_PROVIDER.id, provider: MACOS_TART_PROVIDER };
    case 'linux':
      throw new Error(`No VM provider is implemented yet for osType "${osType}".`);
    default:
      throw new Error(`Unsupported osType "${String(osType)}".`);
  }
};

const main = async () => {
  try {
    const input = parseInput();
    const resolved = resolveProvider(input);
    let output: VmToolOutput;
    switch (input.action) {
      case 'create':
        output = await resolved.provider.create(requireCreateInput(input));
        break;
      case 'stop':
        output = await resolved.provider.stop(requireVmName(input));
        break;
      case 'delete':
        output = await resolved.provider.delete({
          ...requireVmName(input),
          deleteDisks: input.deleteDisks ?? false,
        });
        break;
      case 'sleep':
        output = await resolved.provider.sleep(requireVmName(input));
        break;
      case 'wakeup':
        output = await resolved.provider.wakeup(requireVmName(input));
        break;
      case 'run_terminal':
        output = await resolved.provider.runTerminal(requireRunTerminalInput(input));
        break;
      default:
        throw new Error(`Unhandled action "${String(input.action)}".`);
    }
    process.stdout.write(
      `${JSON.stringify({
        ...output,
        osType: output.osType ?? resolved.osType,
        provider: output.provider ?? resolved.providerId,
      })}\n`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    process.stdout.write(
      `${JSON.stringify({
        success: false,
        platform: process.platform,
        error: message,
      } satisfies VmToolOutput)}\n`
    );
    process.exitCode = 1;
  }
};

void main();
