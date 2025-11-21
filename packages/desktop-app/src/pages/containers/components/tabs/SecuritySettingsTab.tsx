import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { TerminalSecuritySettings as ContainerSecuritySettings } from '@aglit-ai/types';
import { AlertCircle, CheckCircle, HelpCircle, RotateCcw } from 'lucide-react';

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

  const [commandsInput, setCommandsInput] = useState('');
  const [readDirectoriesInput, setReadDirectoriesInput] = useState(
    DEFAULT_ALLOWED_READ_DIRECTORIES.join('\n')
  );
  const [writeDirectoriesInput, setWriteDirectoriesInput] = useState(
    DEFAULT_ALLOWED_WRITE_DIRECTORIES.join('\n')
  );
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

  const initialCommandsRef = useRef('');
  const initialReadDirectoriesRef = useRef(DEFAULT_ALLOWED_READ_DIRECTORIES.join('\n'));
  const initialWriteDirectoriesRef = useRef(DEFAULT_ALLOWED_WRITE_DIRECTORIES.join('\n'));
  const initialRuntimeRef = useRef<'podman' | 'docker'>(DEFAULT_CONTAINER_RUNTIME);
  const initialPortMappingsRef = useRef(DEFAULT_PORT_MAPPINGS_TEXT);
  const initialNetworkAccessRef = useRef<'proxy' | 'host' | 'none'>(DEFAULT_NETWORK_ACCESS);
  const lastSaveSignalRef = useRef<number | undefined>(saveSignal);

  useEffect(() => {
    const commandsString = (() => {
      if (currentSecurity?.allowedCommands?.length) {
        if (currentSecurity.allowedCommands.includes('*')) {
          return '*';
        }
        return currentSecurity.allowedCommands.join('\n');
      }
      return DEFAULT_ALLOWED_COMMANDS.join('\n');
    })();

    const readDirectories = currentSecurity?.allowedReadDirectories?.length
      ? currentSecurity.allowedReadDirectories
      : DEFAULT_ALLOWED_READ_DIRECTORIES;
    const writeDirectories = currentSecurity?.allowedWriteDirectories?.length
      ? currentSecurity.allowedWriteDirectories
      : DEFAULT_ALLOWED_WRITE_DIRECTORIES;
    const readDirectoriesString = readDirectories.join('\n');
    const writeDirectoriesString = writeDirectories.join('\n');
    const runtimeValue = currentSecurity?.containerRuntime === 'docker' ? 'docker' : 'podman';
    const portMappingsString = stringifyPortMappings(
      currentSecurity?.portMappings ?? DEFAULT_PORT_MAPPINGS
    );
    const networkValue = currentSecurity?.networkAccess ?? DEFAULT_NETWORK_ACCESS;

    setCommandsInput(commandsString);
    setReadDirectoriesInput(readDirectoriesString);
    setWriteDirectoriesInput(writeDirectoriesString);
    setContainerRuntime(runtimeValue);
    setPortMappingsInput(portMappingsString);
    setNetworkAccess(networkValue);
    setSuccessMessage(null);
    setErrorMessage(null);
    initialCommandsRef.current = commandsString;
    initialReadDirectoriesRef.current = readDirectoriesString;
    initialWriteDirectoriesRef.current = writeDirectoriesString;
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
    setCommandsInput(DEFAULT_ALLOWED_COMMANDS.join('\n'));
    setReadDirectoriesInput(DEFAULT_ALLOWED_READ_DIRECTORIES.join('\n'));
    setWriteDirectoriesInput(DEFAULT_ALLOWED_WRITE_DIRECTORIES.join('\n'));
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

    const readDirectories = readDirectoriesInput
      .split('\n')
      .map(dir => dir.trim())
      .filter(Boolean);

    const writeDirectories = writeDirectoriesInput
      .split('\n')
      .map(dir => dir.trim())
      .filter(Boolean);

    const commands = commandsInput
      .split('\n')
      .map(cmd => cmd.trim())
      .filter(Boolean);

    const effectiveReadDirectories = readDirectories.length
      ? readDirectories
      : DEFAULT_ALLOWED_READ_DIRECTORIES;
    const effectiveWriteDirectories = writeDirectories.length
      ? writeDirectories
      : DEFAULT_ALLOWED_WRITE_DIRECTORIES;
    const mergedReadDirectories = Array.from(
      new Set([...effectiveReadDirectories, ...effectiveWriteDirectories])
    );

    const effectiveCommands = (() => {
      if (!commands.length) {
        return [...DEFAULT_ALLOWED_COMMANDS];
      }

      if (commands.includes('*')) {
        return ['*'];
      }

      return commands;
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
      initialCommandsRef.current = commandsInput;
      initialReadDirectoriesRef.current = readDirectoriesInput;
      initialWriteDirectoriesRef.current = writeDirectoriesInput;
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
    commandsInput,
    currentSecurity?.workingDirectory,
    disabled,
    item.id,
    networkAccess,
    onSavingChange,
    onUpdateSecurity,
    parsePortMappings,
    portMappingsInput,
    readDirectoriesInput,
    writeDirectoriesInput,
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

  const normalizeMultiline = useCallback((value: string) => {
    return value
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
  }, []);

  const hasPendingChanges = useMemo(() => {
    const currentCommands = normalizeMultiline(initialCommandsRef.current);
    const nextCommands = normalizeMultiline(commandsInput);
    const currentReadDirectories = normalizeMultiline(initialReadDirectoriesRef.current);
    const nextReadDirectories = normalizeMultiline(readDirectoriesInput);
    const currentWriteDirectories = normalizeMultiline(initialWriteDirectoriesRef.current);
    const nextWriteDirectories = normalizeMultiline(writeDirectoriesInput);
    const currentPortMappings = normalizeMultiline(initialPortMappingsRef.current);
    const nextPortMappings = normalizeMultiline(portMappingsInput);

    return (
      JSON.stringify(nextCommands) !== JSON.stringify(currentCommands) ||
      JSON.stringify(nextReadDirectories) !== JSON.stringify(currentReadDirectories) ||
      JSON.stringify(nextWriteDirectories) !== JSON.stringify(currentWriteDirectories) ||
      JSON.stringify(nextPortMappings) !== JSON.stringify(currentPortMappings) ||
      containerRuntime !== initialRuntimeRef.current ||
      networkAccess !== initialNetworkAccessRef.current
    );
  }, [
    commandsInput,
    containerRuntime,
    networkAccess,
    normalizeMultiline,
    portMappingsInput,
    readDirectoriesInput,
    writeDirectoriesInput,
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
      setCommandsInput(initialCommandsRef.current);
      setReadDirectoriesInput(initialReadDirectoriesRef.current);
      setWriteDirectoriesInput(initialWriteDirectoriesRef.current);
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
          <div className="rounded-2xl border border-neutral-200/70 bg-white/80 p-5 shadow-sm dark:border-neutral-700/70 dark:bg-neutral-900/70">
            <div className="space-y-6">
              <div>
                <div className="flex flex-col gap-3 lg:hidden">
                  <div className="rounded-2xl border border-neutral-200/70 bg-white px-4 py-3 text-xs text-neutral-500 shadow-sm dark:border-neutral-700/70 dark:bg-neutral-900/70 dark:text-neutral-300">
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
                  className="mt-2 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 shadow-inner focus:border-sky-400 focus:outline-none dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-100 disabled:cursor-not-allowed disabled:bg-neutral-200 dark:disabled:bg-neutral-800"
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
                  className="mt-2 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 shadow-inner focus:border-sky-400 focus:outline-none dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-100 disabled:cursor-not-allowed disabled:bg-neutral-200 dark:disabled:bg-neutral-800"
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
                  className="mt-2 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 shadow-inner focus:border-sky-400 focus:outline-none dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-100 disabled:cursor-not-allowed disabled:bg-neutral-200 dark:disabled:bg-neutral-800"
                  disabled={disabled}
                />
                <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                  Map development ports from the container to the host (for example{' '}
                  <code>5173:5173</code>). Add <code>/udp</code> to forward UDP traffic. Leave blank
                  to skip port forwarding.
                </p>

                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Allowed commands (one per line)
                </label>
                <textarea
                  value={commandsInput}
                  onChange={event => {
                    setCommandsInput(event.target.value);
                    setSuccessMessage(null);
                    setErrorMessage(null);
                  }}
                  placeholder="ls\nnpm\ngit"
                  rows={4}
                  className="mt-2 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 shadow-inner focus:border-sky-400 focus:outline-none dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-100 disabled:cursor-not-allowed disabled:bg-neutral-200 dark:disabled:bg-neutral-800"
                  disabled={disabled}
                />
                <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                  Leave blank to keep the default safe commands and list additional binaries to
                  expand the allowlist.
                </p>
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                    Allowed read directories (one per line)
                  </label>
                  <textarea
                    value={readDirectoriesInput}
                    onChange={event => {
                      setReadDirectoriesInput(event.target.value);
                      setSuccessMessage(null);
                      setErrorMessage(null);
                    }}
                    placeholder={'${workspace}\n${session}\n~\n/tmp'}
                    rows={4}
                    className="mt-2 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 shadow-inner focus:border-sky-400 focus:outline-none dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-100 disabled:cursor-not-allowed disabled:bg-neutral-200 dark:disabled:bg-neutral-800"
                    disabled={disabled}
                  />
                  <p className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                    <span className="flex items-center gap-1">
                      <code className="font-mono">{'${workspace}'}</code>
                      <span className="group relative inline-flex items-center">
                        <HelpCircle
                          className="h-3.5 w-3.5 cursor-help text-neutral-400 dark:text-neutral-500"
                          aria-label="Workspace placeholder information"
                        />
                        <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 px-2 py-1 text-[10px] text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 dark:bg-neutral-100 dark:text-neutral-900">
                          Expands to the root of your current project workspace.
                        </span>
                      </span>
                    </span>
                    <span>and</span>
                    <span className="flex items-center gap-1">
                      <code className="font-mono">{'${session}'}</code>
                      <span className="group relative inline-flex items-center">
                        <HelpCircle
                          className="h-3.5 w-3.5 cursor-help text-neutral-400 dark:text-neutral-500"
                          aria-label="Session placeholder information"
                        />
                        <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 px-2 py-1 text-[10px] text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 dark:bg-neutral-100 dark:text-neutral-900">
                          Resolves to the isolated storage directory for this agent session.
                        </span>
                      </span>
                    </span>
                    <span>placeholders to scope what the agent can inspect.</span>
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                    Allowed write directories (one per line)
                  </label>
                  <textarea
                    value={writeDirectoriesInput}
                    onChange={event => {
                      setWriteDirectoriesInput(event.target.value);
                      setSuccessMessage(null);
                      setErrorMessage(null);
                    }}
                    placeholder={'${session}\n${session_tools}\n/tmp'}
                    rows={4}
                    className="mt-2 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 shadow-inner focus:border-sky-400 focus:outline-none dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-100 disabled:cursor-not-allowed disabled:bg-neutral-200 dark:disabled:bg-neutral-800"
                    disabled={disabled}
                  />
                  <p className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                    <span className="flex items-center gap-1">
                      <code className="font-mono">{'${session}'}</code>
                      <span className="group relative inline-flex items-center">
                        <HelpCircle
                          className="h-3.5 w-3.5 cursor-help text-neutral-400 dark:text-neutral-500"
                          aria-label="Session placeholder information"
                        />
                        <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 px-2 py-1 text-[10px] text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 dark:bg-neutral-100 dark:text-neutral-900">
                          Resolves to the isolated storage directory for this agent session.
                        </span>
                      </span>
                    </span>
                    <span className="flex items-center gap-1">
                      <code className="font-mono">{'${session_tools}'}</code>
                      <span className="group relative inline-flex items-center">
                        <HelpCircle
                          className="h-3.5 w-3.5 cursor-help text-neutral-400 dark:text-neutral-500"
                          aria-label="Tool directory placeholder information"
                        />
                        <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 px-2 py-1 text-[10px] text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 dark:bg-neutral-100 dark:text-neutral-900">
                          Points to ~/.aglit-ai/tools/&lt;session-id&gt; for the active session.
                        </span>
                      </span>
                    </span>
                    <span>to control where the agent can write output.</span>
                  </p>
                </div>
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
                      ? 'cursor-not-allowed border-neutral-200 text-neutral-400 dark:border-neutral-700 dark:text-neutral-600'
                      : 'border-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:border-neutral-600 dark:text-neutral-300 dark:hover:bg-neutral-800'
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
