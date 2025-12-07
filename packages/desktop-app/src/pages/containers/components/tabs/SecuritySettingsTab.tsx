import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { TerminalSecuritySettings as ContainerSecuritySettings } from '@aglit-ai/types';
import { AlertCircle, CheckCircle, RotateCcw } from 'lucide-react';
import { TerminalSecurityCard } from '@aglit-ai/shared-ui';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';

interface ContainerProfile {
  id: string;
  settings?: {
    securitySettings?: ContainerSecuritySettings;
    sandbox?: ContainerSecuritySettings;
    [key: string]: unknown;
  };
}

interface SecuritySettingsTabProps {
  item: ContainerProfile;
  onUpdateSecurity?: (profileId: string, config: ContainerSecuritySettings) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  resetSignal?: number;
  saveSignal?: number;
  disabled?: boolean;
}

const DEFAULT_ALLOWED_READ_DIRECTORIES = ['${workspace}', '${session}', '/tmp'];
const DEFAULT_ALLOWED_WRITE_DIRECTORIES = ['${workspace}', '${session}', '/tmp'];
const DEFAULT_ALLOWED_COMMANDS = [
  'ls',
  'cat',
  'grep',
  'find',
  'mkdir',
  'cp',
  'mv',
  'echo',
  'pwd',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  'touch',
  'file',
  'du',
  'df',
  'claude',
  'codex',
  'aglit',
];
const DEFAULT_CONTAINER_RUNTIME: 'podman' | 'docker' = 'podman';
const DEFAULT_PORT_MAPPINGS = [
  { hostPort: 3000, containerPort: 3000, protocol: 'tcp' as const },
  { hostPort: 5173, containerPort: 5173, protocol: 'tcp' as const },
  { hostPort: 8000, containerPort: 8000, protocol: 'tcp' as const },
  { hostPort: 8080, containerPort: 8080, protocol: 'tcp' as const },
];
const DEFAULT_NETWORK_ACCESS: 'proxy' | 'host' | 'none' = 'proxy';

const formatPortMappingLine = (mapping: {
  hostPort: number;
  containerPort: number;
  protocol?: string;
}): string => {
  const protocol = mapping.protocol?.toLowerCase() === 'udp' ? 'udp' : 'tcp';
  return protocol === 'udp'
    ? `${mapping.hostPort}:${mapping.containerPort}/udp`
    : `${mapping.hostPort}:${mapping.containerPort}`;
};

const stringifyPortMappings = (
  mappings?: Array<{ hostPort: number; containerPort: number; protocol?: string }>
): string => {
  if (!mappings || mappings.length === 0) {
    return '';
  }
  return mappings.map(formatPortMappingLine).join('\n');
};

const DEFAULT_PORT_MAPPINGS_TEXT = stringifyPortMappings(DEFAULT_PORT_MAPPINGS);

export function SecuritySettingsTab({
  item,
  onUpdateSecurity,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled = false,
}: SecuritySettingsTabProps) {
  const currentSecurity = useMemo(
    () => item.settings?.securitySettings || item.settings?.sandbox,
    [item.settings?.securitySettings, item.settings?.sandbox]
  );

  const [commands, setCommands] = useState<string[]>([]);
  const [readDirectories, setReadDirectories] = useState<string[]>(DEFAULT_ALLOWED_READ_DIRECTORIES);
  const [writeDirectories, setWriteDirectories] = useState<string[]>(DEFAULT_ALLOWED_WRITE_DIRECTORIES);
  const [containerRuntime, setContainerRuntime] = useState<'podman' | 'docker'>(
    DEFAULT_CONTAINER_RUNTIME
  );
  const [portMappingsInput, setPortMappingsInput] = useState(DEFAULT_PORT_MAPPINGS_TEXT);
  const [networkAccess, setNetworkAccess] = useState<'proxy' | 'host' | 'none'>(
    DEFAULT_NETWORK_ACCESS
  );
  const [saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const initialCommandsRef = useRef<string[]>([]);
  const initialReadDirectoriesRef = useRef<string[]>(DEFAULT_ALLOWED_READ_DIRECTORIES);
  const initialWriteDirectoriesRef = useRef<string[]>(DEFAULT_ALLOWED_WRITE_DIRECTORIES);
  const initialRuntimeRef = useRef<'podman' | 'docker'>(DEFAULT_CONTAINER_RUNTIME);
  const initialPortMappingsRef = useRef(DEFAULT_PORT_MAPPINGS_TEXT);
  const initialNetworkAccessRef = useRef<'proxy' | 'host' | 'none'>(DEFAULT_NETWORK_ACCESS);
  const lastSaveSignalRef = useRef<number | undefined>(saveSignal);

  useEffect(() => {
    const commandsArray = (() => {
      if (currentSecurity?.allowedCommands?.length) {
        if (currentSecurity.allowedCommands.includes('*')) {
          return ['*'];
        }
        return [...currentSecurity.allowedCommands];
      }
      return [...DEFAULT_ALLOWED_COMMANDS];
    })();

    const readDirs = currentSecurity?.allowedReadDirectories?.length
      ? [...currentSecurity.allowedReadDirectories]
      : [...DEFAULT_ALLOWED_READ_DIRECTORIES];
    const writeDirs = currentSecurity?.allowedWriteDirectories?.length
      ? [...currentSecurity.allowedWriteDirectories]
      : [...DEFAULT_ALLOWED_WRITE_DIRECTORIES];
    const runtimeValue = currentSecurity?.containerRuntime === 'docker' ? 'docker' : 'podman';
    const portMappingsString = stringifyPortMappings(
      currentSecurity?.portMappings ?? DEFAULT_PORT_MAPPINGS
    );
    const networkValue = currentSecurity?.networkAccess ?? DEFAULT_NETWORK_ACCESS;

    setCommands(commandsArray);
    setReadDirectories(readDirs);
    setWriteDirectories(writeDirs);
    setContainerRuntime(runtimeValue);
    setPortMappingsInput(portMappingsString);
    setNetworkAccess(networkValue);
    setSuccessMessage(null);
    setErrorMessage(null);
    initialCommandsRef.current = commandsArray;
    initialReadDirectoriesRef.current = readDirs;
    initialWriteDirectoriesRef.current = writeDirs;
    initialRuntimeRef.current = runtimeValue;
    initialPortMappingsRef.current = portMappingsString;
    initialNetworkAccessRef.current = networkValue;
  }, [
    currentSecurity?.allowedCommands,
    currentSecurity?.allowedReadDirectories,
    currentSecurity?.allowedWriteDirectories,
    currentSecurity?.containerRuntime,
    currentSecurity?.networkAccess,
    currentSecurity?.portMappings,
    item.id,
  ]);

  const handleResetDefaults = useCallback(() => {
    if (disabled) {
      return;
    }
    setCommands([...DEFAULT_ALLOWED_COMMANDS]);
    setReadDirectories([...DEFAULT_ALLOWED_READ_DIRECTORIES]);
    setWriteDirectories([...DEFAULT_ALLOWED_WRITE_DIRECTORIES]);
    setContainerRuntime(DEFAULT_CONTAINER_RUNTIME);
    setPortMappingsInput(DEFAULT_PORT_MAPPINGS_TEXT);
    setNetworkAccess(DEFAULT_NETWORK_ACCESS);
    setSuccessMessage(null);
    setErrorMessage(null);
  }, [disabled]);

  const parsePortMappings = useCallback(
    (
      value: string
    ): {
      mappings?: Array<{ hostPort: number; containerPort: number; protocol?: 'tcp' | 'udp' }>;
      error?: string;
    } => {
      const lines = value
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);

      if (lines.length === 0) {
        return { mappings: [] };
      }

      const mappings: Array<{ hostPort: number; containerPort: number; protocol?: 'tcp' | 'udp' }> =
        [];

      for (const line of lines) {
        const match = line.match(/^(\d+)\s*:\s*(\d+)(?:\s*\/\s*(tcp|udp))?$/i);
        if (!match) {
          return {
            error: `Invalid port mapping "${line}". Use host:container or host:container/udp.`,
          };
        }

        const hostPort = Number(match[1]);
        const containerPort = Number(match[2]);
        const protocol = match[3] ? (match[3].toLowerCase() as 'tcp' | 'udp') : 'tcp';

        if (!Number.isFinite(hostPort) || !Number.isFinite(containerPort)) {
          return { error: `Invalid port numbers in mapping "${line}".` };
        }

        mappings.push({ hostPort, containerPort, protocol });
      }

      return { mappings };
    },
    []
  );

  const handleSave = useCallback(async () => {
    if (disabled || !onUpdateSecurity) {
      return;
    }

    setSaving(true);
    onSavingChange?.(true);
    setSuccessMessage(null);
    setErrorMessage(null);

    const sanitizedReadDirs = readDirectories.map(d => d.trim()).filter(Boolean);
    const sanitizedWriteDirs = writeDirectories.map(d => d.trim()).filter(Boolean);
    const sanitizedCommands = commands.map(c => c.trim()).filter(Boolean);

    const effectiveReadDirectories = sanitizedReadDirs.length
      ? sanitizedReadDirs
      : DEFAULT_ALLOWED_READ_DIRECTORIES;
    const effectiveWriteDirectories = sanitizedWriteDirs.length
      ? sanitizedWriteDirs
      : DEFAULT_ALLOWED_WRITE_DIRECTORIES;
    const mergedReadDirectories = Array.from(
      new Set([...effectiveReadDirectories, ...effectiveWriteDirectories])
    );

    const effectiveCommands = (() => {
      if (!sanitizedCommands.length) {
        return [...DEFAULT_ALLOWED_COMMANDS];
      }

      if (sanitizedCommands.includes('*')) {
        return ['*'];
      }

      return sanitizedCommands;
    })();

    const { mappings: parsedPortMappings, error: portMappingError } =
      parsePortMappings(portMappingsInput);

    if (portMappingError) {
      setErrorMessage(portMappingError);
      setSaving(false);
      onSavingChange?.(false);
      return;
    }

    const config: ContainerSecuritySettings = {
      ...(currentSecurity?.workingDirectory
        ? { workingDirectory: currentSecurity.workingDirectory }
        : {}),
      allowedReadDirectories: mergedReadDirectories,
      allowedWriteDirectories: effectiveWriteDirectories,
      allowedCommands: effectiveCommands,
      containerRuntime,
      portMappings: parsedPortMappings ?? [],
      networkAccess,
    };

    try {
      await onUpdateSecurity(item.id, config);
      setSuccessMessage('Security settings updated.');
      initialCommandsRef.current = [...commands];
      initialReadDirectoriesRef.current = [...readDirectories];
      initialWriteDirectoriesRef.current = [...writeDirectories];
      initialRuntimeRef.current = containerRuntime;
      initialPortMappingsRef.current = portMappingsInput;
      initialNetworkAccessRef.current = networkAccess;
    } catch (error) {
      setErrorMessage('Failed to update security settings. Please try again.');
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  }, [
    commands,
    containerRuntime,
    currentSecurity?.workingDirectory,
    disabled,
    item.id,
    networkAccess,
    onSavingChange,
    onUpdateSecurity,
    parsePortMappings,
    portMappingsInput,
    readDirectories,
    writeDirectories,
  ]);

  const securitySummary = useMemo(() => {
    const commandList = currentSecurity?.allowedCommands;
    let commandLabel = 'Default safe commands';
    if (commandList?.includes('*')) {
      commandLabel = 'All commands allowed';
    } else if (commandList && commandList.length) {
      commandLabel = `${commandList.length} whitelisted command${commandList.length === 1 ? '' : 's'}`;
    }

    const readList = currentSecurity?.allowedReadDirectories;
    const writeList = currentSecurity?.allowedWriteDirectories;
    const runtime = currentSecurity?.containerRuntime === 'docker' ? 'Docker' : 'Podman';
    const portMappings = currentSecurity?.portMappings ?? [];
    const networkMode = currentSecurity?.networkAccess ?? DEFAULT_NETWORK_ACCESS;

    const directoryLabel = [
      readList?.includes('*')
        ? 'Read: all'
        : readList && readList.length
          ? `Read: ${readList.length}`
          : 'Read: default',
      writeList?.includes('*')
        ? 'Write: all'
        : writeList && writeList.length
          ? `Write: ${writeList.length}`
          : 'Write: default',
    ].join(' • ');

    const portLabel = portMappings.length
      ? `${portMappings.length} forwarded port${portMappings.length === 1 ? '' : 's'}`
      : 'No forwarded ports';

    const networkLabel =
      networkMode === 'host'
        ? 'Network: host'
        : networkMode === 'none'
          ? 'Network: isolated'
          : 'Network: proxy';

    return { commandLabel, directoryLabel, runtime, portLabel, networkLabel };
  }, [
    currentSecurity?.allowedCommands,
    currentSecurity?.allowedReadDirectories,
    currentSecurity?.allowedWriteDirectories,
    currentSecurity?.containerRuntime,
    currentSecurity?.networkAccess,
    currentSecurity?.portMappings,
  ]);

  const normalizeArray = useCallback((arr: string[]) => {
    return arr.map(item => item.trim()).filter(Boolean).sort();
  }, []);

  const normalizeMultiline = useCallback((value: string) => {
    return value.split('\n').map(line => line.trim()).filter(Boolean).sort();
  }, []);

  const hasPendingChanges = useMemo(() => {
    const currentCommands = normalizeArray(initialCommandsRef.current);
    const nextCommands = normalizeArray(commands);
    const currentReadDirs = normalizeArray(initialReadDirectoriesRef.current);
    const nextReadDirs = normalizeArray(readDirectories);
    const currentWriteDirs = normalizeArray(initialWriteDirectoriesRef.current);
    const nextWriteDirs = normalizeArray(writeDirectories);
    const currentPortMappings = normalizeMultiline(initialPortMappingsRef.current);
    const nextPortMappings = normalizeMultiline(portMappingsInput);

    return (
      JSON.stringify(nextCommands) !== JSON.stringify(currentCommands) ||
      JSON.stringify(nextReadDirs) !== JSON.stringify(currentReadDirs) ||
      JSON.stringify(nextWriteDirs) !== JSON.stringify(currentWriteDirs) ||
      JSON.stringify(nextPortMappings) !== JSON.stringify(currentPortMappings) ||
      containerRuntime !== initialRuntimeRef.current ||
      networkAccess !== initialNetworkAccessRef.current
    );
  }, [
    commands,
    containerRuntime,
    networkAccess,
    normalizeArray,
    normalizeMultiline,
    portMappingsInput,
    readDirectories,
    writeDirectories,
  ]);

  useEffect(() => {
    onDirtyChange?.(hasPendingChanges);
  }, [hasPendingChanges, onDirtyChange]);

  const lastResetSignalRef = useRef<number | undefined>(resetSignal);

  useEffect(() => {
    if (resetSignal === undefined) {
      return;
    }

    if (lastResetSignalRef.current === undefined) {
      lastResetSignalRef.current = resetSignal;
      return;
    }

    if (resetSignal !== lastResetSignalRef.current) {
      setCommands([...initialCommandsRef.current]);
      setReadDirectories([...initialReadDirectoriesRef.current]);
      setWriteDirectories([...initialWriteDirectoriesRef.current]);
      setContainerRuntime(initialRuntimeRef.current);
      setPortMappingsInput(initialPortMappingsRef.current);
      setNetworkAccess(initialNetworkAccessRef.current);
      setSuccessMessage(null);
      setErrorMessage(null);
      lastResetSignalRef.current = resetSignal;
    }
  }, [resetSignal]);

  useEffect(() => {
    if (saveSignal === undefined || disabled) {
      return;
    }

    if (lastSaveSignalRef.current === undefined) {
      lastSaveSignalRef.current = saveSignal;
      return;
    }

    if (saveSignal !== lastSaveSignalRef.current) {
      lastSaveSignalRef.current = saveSignal;
      handleSave().catch(error => {
        console.error('Failed to save container security settings from footer:', error);
      });
    }
  }, [saveSignal, disabled, handleSave]);

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Sandbox controls"
        description="Define the sandbox rules applied whenever this profile launches a containerized session."
      >
        <div className="space-y-6">
          <div className="rounded-2xl border border-neutral-200/70 bg-white/80 p-5 shadow-sm dark:border-slate-700/70 dark:bg-slate-900/70">
            <div className="space-y-6">
              <div>
                <div className="flex flex-col gap-3 lg:hidden">
                  <div className="rounded-2xl border border-neutral-200/70 bg-white px-4 py-3 text-xs text-neutral-500 shadow-sm dark:border-slate-700/70 dark:bg-slate-900/70 dark:text-neutral-300">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
                      Current policy
                    </div>
                    <div className="mt-1 text-sm font-semibold text-neutral-800 dark:text-neutral-100">
                      {securitySummary.commandLabel}
                    </div>
                    <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      {securitySummary.directoryLabel}
                    </div>
                    <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      Runtime: {securitySummary.runtime}
                    </div>
                    <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      {securitySummary.portLabel}
                    </div>
                    <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      {securitySummary.networkLabel}
                    </div>
                  </div>
                </div>

                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Container runtime
                </label>
                <select
                  value={containerRuntime}
                  onChange={event => {
                    setContainerRuntime(event.target.value as 'podman' | 'docker');
                    setSuccessMessage(null);
                    setErrorMessage(null);
                  }}
                  className="mt-2 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={disabled}
                >
                  <option value="podman">Podman (default)</option>
                  <option value="docker">Docker</option>
                </select>
                <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                  Select the container engine to use when this profile runs in container mode.
                </p>

                <label className="mt-4 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Network access
                </label>
                <select
                  value={networkAccess}
                  onChange={event => {
                    setNetworkAccess(event.target.value as 'proxy' | 'host' | 'none');
                    setSuccessMessage(null);
                    setErrorMessage(null);
                  }}
                  className="mt-2 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={disabled}
                >
                  <option value="proxy">Proxy through host network (default)</option>
                  <option value="host">Share host network (host mode)</option>
                  <option value="none">Isolated network (no external access)</option>
                </select>
                <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                  Choose how this container connects to the network. Proxy reuses the host’s
                  connectivity, host exposes all host interfaces, and isolated disables external
                  access entirely.
                </p>

                <label className="mt-4 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Forwarded ports (host:container[/protocol], one per line)
                </label>
                <textarea
                  value={portMappingsInput}
                  onChange={event => {
                    setPortMappingsInput(event.target.value);
                    setSuccessMessage(null);
                    setErrorMessage(null);
                  }}
                  placeholder="3000:3000\n5173:5173\n8080:8080/udp"
                  rows={3}
                  className="mt-2 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={disabled}
                />
                <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                  Map development ports from the container to the host (for example{' '}
                  <code>5173:5173</code>). Add <code>/udp</code> to forward UDP traffic. Leave blank
                  to skip port forwarding.
                </p>

                <TerminalSecurityCard
                  allowedCommands={commands}
                  allowedReadDirectories={readDirectories}
                  allowedWriteDirectories={writeDirectories}
                  onCommandsChange={values => {
                    setCommands(values);
                    setSuccessMessage(null);
                    setErrorMessage(null);
                  }}
                  onReadDirectoriesChange={values => {
                    setReadDirectories(values);
                    setSuccessMessage(null);
                    setErrorMessage(null);
                  }}
                  onWriteDirectoriesChange={values => {
                    setWriteDirectories(values);
                    setSuccessMessage(null);
                    setErrorMessage(null);
                  }}
                  disabled={disabled}
                  variant="settings"
                />
              </div>

              {!disabled && errorMessage ? (
                <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-500/60 dark:bg-amber-900/30 dark:text-amber-200">
                  <AlertCircle className="h-4 w-4" />
                  <span>{errorMessage}</span>
                </div>
              ) : null}

              {!disabled && successMessage ? (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-500/60 dark:bg-emerald-900/30 dark:text-emerald-200">
                  <CheckCircle className="h-4 w-4" />
                  <span>{successMessage}</span>
                </div>
              ) : null}

              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={handleResetDefaults}
                  disabled={saving || disabled}
                  className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-xs font-medium transition-colors ${
                    saving || disabled
                      ? 'cursor-not-allowed border-neutral-200 text-neutral-400 dark:border-slate-700 dark:text-slate-600'
                      : 'border-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <RotateCcw className="h-4 w-4" />
                  Restore defaults
                </button>
              </div>
            </div>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
}
