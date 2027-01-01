import { PERSONAL_TEAM_NAME } from '@aglit-ai/runtime-api/provider/employee-profiles';
import { ChatModelFields, type ChatModelPickerProps } from '../shared/ChatModelPicker';
import { Check, ChevronDown, Search, Settings } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNativeWorkspaceEmployees } from '../../../hooks/useNativeWorkspaceEmployees';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import { getDeviceEmployeeEmployeeId, isDeviceOffline, mergeCanonicalDeviceOptions } from '../../aglit/RemoteEmployeeSelector.model';
import { useOpenWindowedChat } from '../new-chat/WindowedChatButton';

type Recipient = { employeeId: string; deviceId: string; name: string; team: string; teamId: string; status?: string };

export function ChatEmployeePicker({ chat, name, onSettings, onCreated, modelPicker }: {
  chat: MiniChatDescriptor;
  name: string;
  onCreated?: (next: MiniChatDescriptor) => void;
  onSettings?: () => void;
  modelPicker?: ChatModelPickerProps;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { openChatFor, busy } = useOpenWindowedChat();
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // A button tap can blur the search field without focusing the button in Safari.
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside, true);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside, true);
    };
  }, [open]);
  return (
    <div ref={container} className="min-w-0">
      <button ref={trigger} type="button" aria-expanded={open} disabled={busy}
        aria-label={`Choose employee, currently ${name}`} title="Choose employee"
        className="flex max-w-full items-center gap-1 rounded-md text-sm font-semibold hover:bg-neutral-100"
        onClick={() => setOpen(!open)}>
        <span className="truncate">{busy ? 'Opening…' : name}</span>
        <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
      </button>
      {open && <EmployeeList modelPicker={modelPicker} chat={chat} onSettings={onSettings}
        onClose={() => { setOpen(false); trigger.current?.focus(); }}
        onChoose={recipient => void openChatFor(recipient.employeeId, recipient.deviceId, recipient.name,
          onCreated ? { onCreated } : { source: chat })} />}
    </div>
  );
}

function EmployeeList({ chat, onClose, onChoose, onSettings, modelPicker }: {
  chat: MiniChatDescriptor;
  onClose: () => void;
  onChoose: (recipient: Recipient) => void;
  onSettings?: () => void;
  modelPicker?: ChatModelPickerProps;
}) {
  const [showModels, setShowModels] = useState(false);
  const [query, setQuery] = useState('');
  const devices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const workspace = useNativeWorkspaceEmployees();
  useEffect(() => {
    // The account stream already refreshes populated rosters on revision and reconnect.
    if (devices.length) return;
    const refresh = useRemoteBootstrapStore.getState().onRefreshRemoteHeaderDevices;
    if (refresh) void Promise.resolve(refresh()).catch(() => {
      // Keep the last known roster available if a refresh fails.
    });
  }, [devices.length]);
  const people = new Map<string, Recipient>();
  for (const device of mergeCanonicalDeviceOptions(devices)) {
    const employeeId = device.employeeId?.trim() || getDeviceEmployeeEmployeeId(device);
    if (!employeeId || !device.deviceId || !device.deviceName || people.has(employeeId)) continue;
    people.set(employeeId, { employeeId, deviceId: device.deviceId, name: device.deviceName,
      status: device.enabled === false ? 'Disabled' : isDeviceOffline(device) ? 'Offline' : undefined,
      team: device.employeeTeam?.name?.trim() || PERSONAL_TEAM_NAME,
      teamId: device.employeeTeam?.id || 'personal' });
  }
  for (const employee of workspace.computers) {
    if (people.has(employee.employeeId)) continue;
    const team = devices.find(device => device.deviceId === employee.deviceId)?.employeeTeam;
    people.set(employee.employeeId, {
      employeeId: employee.employeeId, deviceId: employee.deviceId, name: employee.name,
      team: team?.name?.trim() || PERSONAL_TEAM_NAME, teamId: team?.id || 'personal',
    });
  }
  const teams = new Map<string, { label: string; members: Recipient[] }>();
  const results = [...people.values()]
    .filter(person => `${person.name} ${person.team}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
  for (const person of results) {
    const group = teams.get(person.teamId);
    if (group) group.members.push(person);
    else teams.set(person.teamId, { label: person.team, members: [person] });
  }
  return (
    <div role="dialog" aria-label="Choose employee"
      className="absolute inset-x-2 top-full z-50 rounded-2xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)] p-2 text-sm text-[var(--aglit-color-text)] shadow-xl"
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
      {modelPicker && <button type="button" aria-expanded={showModels}
        className="mb-1 flex min-h-10 w-full items-center justify-between rounded-xl px-3 hover:bg-neutral-500/10"
        onClick={() => setShowModels(value => !value)}>
        Change model <ChevronDown size={16} aria-hidden="true" />
      </button>}
      {showModels && modelPicker ? (
        <div className="max-h-[min(24rem,50dvh)] overflow-y-auto overscroll-contain">
          <ChatModelFields {...modelPicker} />
        </div>
      ) : <>
      <label className="mb-1 flex items-center gap-2 rounded-xl border border-[var(--aglit-line-soft)] px-3 focus-within:border-current">
        <Search aria-hidden="true" size={16} className="shrink-0 text-[var(--aglit-color-secondary)]" />
        <input autoFocus type="search" placeholder="Search employees or teams" aria-label="Search employees or teams"
          className="min-h-11 min-w-0 flex-1 bg-transparent outline-none" value={query}
          onChange={event => setQuery(event.target.value)} />
      </label>
      <div className="max-h-[min(18rem,40dvh)] overflow-y-auto overscroll-contain">
        {workspace.error && <p role="status" className="p-2 text-xs">{workspace.error}
          <button type="button" className="ml-2 underline" onClick={workspace.retry}>Retry</button>
        </p>}
        {[...teams].map(([id, { label, members }]) => (
          <section key={id} aria-label={label} className="py-1">
            <h3 className="px-3 py-1 text-xs font-semibold text-[var(--aglit-color-secondary)]">{label}</h3>
            {members.map(person => {
              const current = person.employeeId === chat.employeeId;
              return (
                <button type="button" key={person.employeeId} aria-current={current}
                  className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-left hover:bg-neutral-500/10 aria-[current=true]:bg-neutral-500/10 aria-[current=true]:font-semibold"
                  onClick={() => { onClose(); if (!current) onChoose(person); }}>
                  <span className="min-w-0 flex-1 truncate">{person.name}</span>
                  {person.status && <span className="text-xs text-[var(--aglit-color-secondary)]">{person.status}</span>}
                  {current && <Check className="h-4 w-4" aria-hidden="true" />}
                </button>
              );
            })}
          </section>
        ))}
        {!results.length && <p className="p-3 text-[var(--aglit-color-secondary)]">No employees found</p>}
      </div>
      </>}
      {chat.sessionId && onSettings && <button type="button" onClick={() => { onClose(); onSettings(); }}
        className="flex w-full items-center gap-2 border-t border-[var(--aglit-line-soft)] px-3 py-3 hover:bg-neutral-500/10">
        <Settings className="h-4 w-4" aria-hidden="true" />Chat settings
      </button>}
    </div>
  );
}
