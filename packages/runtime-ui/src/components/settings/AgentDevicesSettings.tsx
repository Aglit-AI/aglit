import { useCallback, useEffect, useRef, useState } from 'react';
import { type RuntimeApi, type ToolInput } from '@aglit-ai/types';
import { executeTool } from '../../hooks/useToolsAPI';
import { useCreateTask, useRunTask } from '../../hooks/useTasks';

type Inventory = RuntimeApi.AgentDeviceSettings;
const buttonClass = 'rounded-xl border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-800 disabled:opacity-50';

export function AgentDevicesSettings({ agentId }: { agentId: string }) {
  const currentAgent = useRef(agentId); currentAgent.current = agentId;
  const [inventory, setInventory] = useState<Inventory>();
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [setupTaskId, setSetupTaskId] = useState<string>();
  const [setupStarted, setSetupStarted] = useState(false);
  const hostId = inventory?.devices.find(device => device.kind === 'laptop')?.deviceId;
  const taskScope = hostId ? { deviceId: hostId, agentId } : undefined;
  const createSetupTask = useCreateTask(taskScope, Boolean(hostId));
  const runSetupTask = useRunTask(taskScope, Boolean(hostId));
  const deviceAction = useCallback(async (action: 'discover_devices' | 'attach_device' | 'detach_device', device_id?: string) => {
    type DeviceArgs = Extract<ToolInput<'p1_employee'>, { action: 'discover_devices' | 'attach_device' | 'detach_device' }>;
    if (action !== 'discover_devices' && !device_id) throw Error('Select a detected device first.');
    const args: DeviceArgs = action === 'discover_devices' ? { action } :
      action === 'attach_device' ? { action, device_id: device_id! } : { action, device_id: device_id! };
    const result = await executeTool({ toolName: 'p1_employee', agentId, persistExecution: action !== 'discover_devices',
      args,
      x_aglit_ai_tool_reason: action === 'discover_devices' ? 'Discover connected devices' :
        action === 'attach_device' ? 'Register selected device' : 'Remove selected device registration' });
    const response = result.data as unknown as { inventory?: Inventory } | undefined;
    if (!result.success || result.isError || !response?.inventory)
      throw Error(result.error || 'Device operation unavailable');
    return response.inventory;
  }, [agentId]);
  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true); setError(undefined);
    try {
      const next = await deviceAction('discover_devices');
      if (!signal?.aborted) { setInventory(next); setSelected(next.available[0]?.deviceId ?? ''); }
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof Error ? failure.message : 'Unable to find connected devices.');
    } finally { if (!signal?.aborted) setBusy(false); }
  }, [deviceAction]);
  useEffect(() => {
    setInventory(undefined); setSelected(''); setSetupTaskId(undefined); setSetupStarted(false); setNotice(undefined);
    const controller = new AbortController(); void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  const attach = async () => {
    if (!selected || busy) return;
    setBusy(true); setError(undefined);
    try {
      const next = await deviceAction('attach_device', selected);
      setInventory(next); setSelected(next.available[0]?.deviceId ?? '');
    } catch (failure) {
      if (currentAgent.current !== agentId) return;
      setError(failure instanceof Error ? failure.message : 'Unable to attach this device.');
    } finally { if (currentAgent.current === agentId) setBusy(false); }
  };
  const attachAll = async () => {
    if (busy || !inventory?.available.length) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    let added = 0;
    try {
      for (const device of inventory.available) {
        const next = await deviceAction('attach_device', device.deviceId);
        if (currentAgent.current !== agentId) return;
        setInventory(next); setSelected(next.available[0]?.deviceId ?? ''); added++;
      }
      setNotice(`Added ${added} devices. Choose one from the chat's device menu to control it.`);
    } catch (failure) {
      if (currentAgent.current !== agentId) return;
      setError(`${added} devices added. ${failure instanceof Error ? failure.message : 'Could not add the remaining devices.'}`);
    } finally { if (currentAgent.current === agentId) setBusy(false); }
  };
  const setup = async () => {
    if (busy || !hostId || setupStarted) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const taskId = setupTaskId ?? (await createSetupTask.mutateAsync({
        name: 'Set up device remote controls',
        description: `On this employee's original computer, inspect registered physical devices and existing simulators. Use the root device-control skill and skills/aglit-device-control/SKILL.md. Configure missing supported capture, typing, keyboard, touch and device-button controls using existing authenticated authority. Reuse existing idle simulators; do not create devices, download runtimes, grant access or reset accounts. Preserve active sessions and do not restart a reserved physical-phone bridge. Register through the employee device flow, verify persisted assignment, then perform a bounded actual capture/tap/swipe/text/Enter/Tab/Backspace check in a disposable field. Report video versus capture-only support and any concrete blocker.`,
      })).id;
      if (currentAgent.current !== agentId) return;
      setSetupTaskId(taskId);
      const result = await runSetupTask.mutateAsync({ taskId, triggerSource: 'manual' });
      if (currentAgent.current !== agentId) return;
      setSetupStarted(true);
      setNotice(`Setup task ${result.taskId} submitted. Check Tasks for progress, then refresh devices.`);
    } catch (failure) {
      if (currentAgent.current !== agentId) return;
      setError(failure instanceof Error ? failure.message : 'Could not start device setup.');
    } finally { if (currentAgent.current === agentId) setBusy(false); }
  };
  const detach = async (deviceId: string) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try {
      const next = await deviceAction('detach_device', deviceId);
      if (currentAgent.current !== agentId) return;
      setInventory(next); setSelected(next.available[0]?.deviceId ?? '');
    } catch (failure) {
      if (currentAgent.current !== agentId) return;
      setError(failure instanceof Error ? failure.message : 'Unable to remove this registration.');
    } finally { if (currentAgent.current === agentId) setBusy(false); }
  };
  return <div className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-4 text-xs text-neutral-800 sm:p-5">
    <div>
      <h3 className="font-semibold text-neutral-950">Devices and simulators</h3>
      <p className="mt-2 leading-5 text-neutral-500">Connect a phone by USB and approve its trust request, or select an existing iOS simulator or connected Android emulator on this computer’s original host. Registered devices are available in the chat’s device menu and Anywhere Access. Start offline simulators on their host before viewing them.</p>
    </div>
    {error && <p role="alert" className="text-amber-800">{error}</p>}
    {notice && <p role="status" className="text-neutral-600">{notice}</p>}
    {inventory?.devices.some(device => ['phone', 'tablet', 'peripheral'].includes(device.kind)) && <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 px-3">
      {inventory.devices.filter(device => ['phone', 'tablet', 'peripheral'].includes(device.kind)).map(device => <li key={device.deviceId} className="flex items-center justify-between gap-3 py-3">
        <span>{device.displayName}{device.capabilities.includes('screen_view') && !device.capabilities.includes('text_input') && <span className="ml-2 text-neutral-500">View only</span>}</span><span className="text-neutral-500">{device.availability === 'online' ? 'Connected' : device.availability === 'offline' ? 'Disconnected' : 'Attached'}</span>
        {['phone', 'tablet'].includes(device.kind) && <button type="button" className={buttonClass} disabled={busy}
          aria-label={'Remove ' + device.displayName} onClick={() => void detach(device.deviceId)}>Remove</button>}
      </li>)}
    </ul>}
    <div className="space-y-3">
      <label className="block text-neutral-600">Phone or existing simulator
        <select value={selected} onChange={event => setSelected(event.target.value)} disabled={busy || !inventory?.available.length}
          className="mt-2 block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-neutral-900">
          {!inventory?.available.length && <option value="">{busy ? 'Finding devices…' : 'No unregistered devices found'}</option>}
          {inventory?.available.map(device => <option key={device.deviceId} value={device.deviceId}>{device.displayName}{device.availability === 'offline' ? ' — Offline' : ''}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass} disabled={busy || !selected} onClick={() => void attach()}>{busy ? 'Connecting…' : 'Add device'}</button>
        <button type="button" className={buttonClass} disabled={busy || !inventory?.available.length} onClick={() => void attachAll()}>Add all available</button>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void load()}>Refresh</button>
        <button type="button" className={buttonClass} disabled={busy || !hostId || setupStarted} onClick={() => void setup()}>{setupStarted ? 'Setup task submitted' : setupTaskId ? 'Resume setup task' : 'Set up controls with an agent'}</button>
      </div>
    </div>
    <div className="space-y-2 leading-5 text-neutral-500">
      {inventory?.connections?.map(connection => <p key={connection.platform}
        className={connection.status === 'unavailable' ? 'text-amber-800' : undefined}>
        <span className="font-medium">{connection.platform === 'ios' ? 'iPhone' : 'Android'}: </span>{connection.message}
      </p>)}
      <details>
        <summary className="cursor-pointer font-medium text-neutral-700">Device setup instructions</summary>
        <ol className="mt-2 list-decimal space-y-2 pl-4">
          <li>iPhone or iPad: connect by USB to this computer’s original host, unlock it and approve Trust This Computer. The host’s iPhone bridge must be installed and ready.</li>
          <li>Android: install platform tools on the original host, enable Developer options and USB debugging on the phone, then approve that host’s debugging key. Start an existing emulator on its host before refreshing.</li>
          <li>iOS simulator: use an existing Xcode simulator on the original Mac. Shutdown simulators can be registered, but must be started before viewing. Keyboard and touch require that simulator’s input companion; registration alone does not configure it.</li>
          <li>Refresh, select the detected device, then choose Add device. To use it, select it in the chat’s device menu. Remove only forgets the registration; it does not delete a simulator or revoke phone trust.</li>
        </ol>
      </details>
      {inventory?.devices.some(device => device.kind === 'phone') && <p>Choose a phone from the device menu in a chat to view its screen, tap, swipe and type.</p>}
    </div>
    {!inventory && !busy && <button type="button" className={buttonClass} onClick={() => void load()}>Try again</button>}
  </div>;
}
