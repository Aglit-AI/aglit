import { useAgentSettingsDeviceId } from './agent-settings-action';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type RuntimeApi, type ToolInput, type P1EmployeeListDeviceInterfacesOutput } from '@aglit-ai/types';
import { executeTool } from '../../hooks/useToolsAPI';
import { useCreateTask, useRunTask } from '../../hooks/useTasks';

type Inventory = RuntimeApi.AgentDeviceSettings;
type DeviceWindowInterface = P1EmployeeListDeviceInterfacesOutput['interfaces'][number];
const windowInterfaceKey = (view: DeviceWindowInterface) => JSON.stringify([view.app_id, view.window_id]);
const deviceKeyPattern = /^[A-Za-z0-9._-]{1,80}$/;
const deviceKeyFromName = (name: string) => name.trim().toLowerCase().normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
const buttonClass = 'rounded-xl border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-800 disabled:opacity-50';

export function AgentDevicesSettings({ employeeId }: { employeeId: string }) {
  const deviceId = useAgentSettingsDeviceId();
  const currentAgent = useRef(employeeId); currentAgent.current = employeeId;
  const [inventory, setInventory] = useState<Inventory>();
  const [descriptionEdit, setDescriptionEdit] = useState<{ id: string; value: string }>();
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [setupTaskId, setSetupTaskId] = useState<string>();
  const [setupStarted, setSetupStarted] = useState(false);
  const [interfaces, setInterfaces] = useState<DeviceWindowInterface[]>();
  const [interfacesLoading, setInterfacesLoading] = useState(false);
  const [registrationError, setRegistrationError] = useState<string>();
  const [selectedInterface, setSelectedInterface] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [deviceKind, setDeviceKind] = useState<'printer' | 'peripheral'>('peripheral');
  const [deviceKey, setDeviceKey] = useState('');
  const [controlDeclaration, setControlDeclaration] = useState('');
  const selectedView = interfaces?.find(view => windowInterfaceKey(view) === selectedInterface);
  const registrationKey = deviceKey.trim() || deviceKeyFromName(deviceName);
  const hostId = inventory?.devices.find(device => device.kind === 'laptop')?.deviceId;
  const taskScope = hostId ? { deviceId: hostId, employeeId } : undefined;
  const createSetupTask = useCreateTask(taskScope, Boolean(hostId));
  const runSetupTask = useRunTask(taskScope, Boolean(hostId));
  const deviceAction = useCallback(async (action: 'discover_devices' | 'attach_device' | 'detach_device', device_id?: string) => {
    type DeviceArgs = Extract<ToolInput<'p1_employee'>, { action: 'discover_devices' | 'attach_device' | 'detach_device' }>;
    if (action !== 'discover_devices' && !device_id) throw Error('Select a detected device first.');
    const args: DeviceArgs = action === 'discover_devices' ? { action } :
      action === 'attach_device' ? { action, device_id: device_id! } : { action, device_id: device_id! };
    const result = await executeTool({ toolName: 'p1_employee', employeeId, deviceId, persistExecution: action !== 'discover_devices',
      args,
      x_aglit_ai_tool_reason: action === 'discover_devices' ? 'Discover connected devices' :
        action === 'attach_device' ? 'Register selected device' : 'Remove selected device registration' });
    const response = result.data as unknown as { inventory?: Inventory } | undefined;
    if (!result.success || result.isError || !response?.inventory)
      throw Error(result.error || 'Device operation unavailable');
    return response.inventory;
  }, [employeeId,deviceId]);
  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true); setError(undefined);
    try {
      const next = await deviceAction('discover_devices');
      if (!signal?.aborted && currentAgent.current === employeeId) { setInventory(next); setSelected(next.available[0]?.deviceId ?? ''); }
    } catch (failure) {
      if (!signal?.aborted && currentAgent.current === employeeId) setError(failure instanceof Error ? failure.message : 'Unable to find connected devices.');
    } finally { if (!signal?.aborted && currentAgent.current === employeeId) setBusy(false); }
  }, [deviceAction, employeeId]);
  useEffect(() => {
    setDescriptionEdit(undefined); setInventory(undefined); setSelected(''); setSetupTaskId(undefined); setSetupStarted(false); setNotice(undefined);
    setInterfaces(undefined); setInterfacesLoading(false); setRegistrationError(undefined);
    setSelectedInterface(''); setDeviceName(''); setDeviceKind('peripheral'); setDeviceKey(''); setControlDeclaration('');
    const controller = new AbortController(); void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  const loadInterfaces = async () => {
    if (interfacesLoading || busy) return;
    setInterfacesLoading(true); setRegistrationError(undefined);
    try {
      const result = await executeTool({ toolName: 'p1_employee', employeeId, deviceId, persistExecution: false,
        args: { action: 'list_device_interfaces' },
        x_aglit_ai_tool_reason: 'List open control windows for device registration' });
      const response = result.data as unknown as { interfaces?: DeviceWindowInterface[] } | undefined;
      if (!result.success || result.isError || !Array.isArray(response?.interfaces))
        throw Error(result.error || 'Unable to list device control windows.');
      if (currentAgent.current !== employeeId) return;
      const nextViews = response.interfaces;
      const nextView = nextViews.find(view => windowInterfaceKey(view) === selectedInterface);
      const nextKey = nextView ? windowInterfaceKey(nextView) : '';
      setInterfaces(nextViews); setSelectedInterface(nextKey);
      if (nextKey !== selectedInterface || !controlDeclaration)
        setControlDeclaration(nextView ? JSON.stringify(nextView.control_interface, null, 2) : '');
      if (!deviceName.trim() && nextView) setDeviceName(nextView.display_name.slice(0, 120));
    } catch (failure) {
      if (currentAgent.current === employeeId)
        setRegistrationError(failure instanceof Error ? failure.message : 'Unable to list control windows.');
    } finally { if (currentAgent.current === employeeId) setInterfacesLoading(false); }
  };
  const selectInterface = (key: string) => {
    const nextView = interfaces?.find(view => windowInterfaceKey(view) === key);
    setSelectedInterface(key);
    setControlDeclaration(nextView ? JSON.stringify(nextView.control_interface, null, 2) : '');
    if (!deviceName.trim() || deviceName === selectedView?.display_name.slice(0, 120))
      setDeviceName(nextView?.display_name.slice(0, 120) ?? '');
    setRegistrationError(undefined);
  };
  const registerView = async () => {
    if (busy || interfacesLoading || !selectedView) return;
    const name = deviceName.trim();
    if (!name || !deviceKeyPattern.test(registrationKey)) {
      setRegistrationError('Enter a device name and a key containing letters, numbers, dots, underscores or dashes.');
      return;
    }
    type RegisterArgs = Extract<ToolInput<'p1_employee'>, { action: 'register_device' }>;
    let declaration: RegisterArgs['control_interface'];
    try { declaration = JSON.parse(controlDeclaration); }
    catch { setRegistrationError('Enter valid JSON for the control interface.'); return; }
    setBusy(true); setRegistrationError(undefined); setNotice(undefined);
    try {
      const args: RegisterArgs = { action: 'register_device', device_key: registrationKey,
        display_name: name, kind: deviceKind, app_id: selectedView.app_id, window_id: selectedView.window_id,
        control_interface: declaration };
      const result = await executeTool({ toolName: 'p1_employee', employeeId, deviceId, persistExecution: true, args,
        x_aglit_ai_tool_reason: 'Register the selected device control window' });
      const response = result.data as unknown as { inventory?: Inventory } | undefined;
      if (!result.success || result.isError || !response?.inventory)
        throw Error(result.error || 'Unable to register this device.');
      if (currentAgent.current !== employeeId) return;
      setInventory(response.inventory); setSelected(response.inventory.available[0]?.deviceId ?? '');
      setNotice('Registered ' + name + '. Select it from a chat’s device menu.');
    } catch (failure) {
      if (currentAgent.current === employeeId)
        setRegistrationError(failure instanceof Error ? failure.message : 'Unable to register this device.');
    } finally { if (currentAgent.current === employeeId) setBusy(false); }
  };
  const saveDescription = async () => {
    if (!descriptionEdit || busy) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const result = await executeTool({ toolName: 'p1_employee', employeeId, deviceId, persistExecution: true,
        args: { action: 'set_device_description', device_id: descriptionEdit.id, description: descriptionEdit.value },
        x_aglit_ai_tool_reason: 'Save assigned device description' });
      const response = result.data as { device_id?: string; description?: string } | undefined;
      if (!result.success || result.isError || response?.device_id !== descriptionEdit.id || typeof response.description !== 'string')
        throw Error(result.error || 'Unable to save the device description.');
      if (currentAgent.current !== employeeId) return;
      setInventory(current => current && { ...current, devices: current.devices.map(device =>
        device.deviceId === response.device_id ? { ...device, description: response.description } : device) });
      setDescriptionEdit(undefined);
      setNotice('Device description saved.');
    } catch (failure) {
      if (currentAgent.current === employeeId)
        setError(failure instanceof Error ? failure.message : 'Unable to save the device description.');
    } finally { if (currentAgent.current === employeeId) setBusy(false); }
  };
  const attach = async () => {
    if (!selected || busy) return;
    setBusy(true); setError(undefined);
    try {
      const next = await deviceAction('attach_device', selected);
      if (currentAgent.current !== employeeId) return;
      setInventory(next); setSelected(next.available[0]?.deviceId ?? '');
    } catch (failure) {
      if (currentAgent.current !== employeeId) return;
      setError(failure instanceof Error ? failure.message : 'Unable to attach this device.');
    } finally { if (currentAgent.current === employeeId) setBusy(false); }
  };
  const attachAll = async () => {
    if (busy || !inventory?.available.length) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    let added = 0;
    try {
      for (const device of inventory.available) {
        const next = await deviceAction('attach_device', device.deviceId);
        if (currentAgent.current !== employeeId) return;
        setInventory(next); setSelected(next.available[0]?.deviceId ?? ''); added++;
      }
      setNotice(`Added ${added} devices. Choose one from the chat's device menu to control it.`);
    } catch (failure) {
      if (currentAgent.current !== employeeId) return;
      setError(`${added} devices added. ${failure instanceof Error ? failure.message : 'Could not add the remaining devices.'}`);
    } finally { if (currentAgent.current === employeeId) setBusy(false); }
  };
  const setup = async () => {
    if (busy || !hostId || setupStarted) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const taskId = setupTaskId ?? (await createSetupTask.mutateAsync({
        name: 'Set up device remote controls',
        description: `On this employee's original computer, inspect registered physical devices and existing simulators. Use the root device-control skill and skills/aglit-device-control/SKILL.md. Configure missing supported capture, typing, keyboard, touch and device-button controls using existing authenticated authority. Reuse existing idle simulators; do not create devices, download runtimes, grant access or reset accounts. Preserve active sessions and do not restart a reserved physical-phone bridge. Register through the employee device flow, verify persisted assignment, then perform a bounded actual capture/tap/swipe/text/Enter/Tab/Backspace check in a disposable field. Report video versus capture-only support and any concrete blocker.`,
      })).id;
      if (currentAgent.current !== employeeId) return;
      setSetupTaskId(taskId);
      const result = await runSetupTask.mutateAsync({ taskId, triggerSource: 'manual' });
      if (currentAgent.current !== employeeId) return;
      setSetupStarted(true);
      setNotice(`Setup task ${result.taskId} submitted. Check Tasks for progress, then refresh devices.`);
    } catch (failure) {
      if (currentAgent.current !== employeeId) return;
      setError(failure instanceof Error ? failure.message : 'Could not start device setup.');
    } finally { if (currentAgent.current === employeeId) setBusy(false); }
  };
  const detach = async (deviceId: string) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try {
      const next = await deviceAction('detach_device', deviceId);
      if (currentAgent.current !== employeeId) return;
      setInventory(next); setSelected(next.available[0]?.deviceId ?? '');
    } catch (failure) {
      if (currentAgent.current !== employeeId) return;
      setError(failure instanceof Error ? failure.message : 'Unable to remove this registration.');
    } finally { if (currentAgent.current === employeeId) setBusy(false); }
  };
  return <div className="space-y-4 rounded-2xl border border-neutral-200 bg-white p-4 text-xs text-neutral-800 sm:p-5">
    <div>
      <h3 className="font-semibold text-neutral-950">Devices</h3>
      <p className="mt-2 leading-5 text-neutral-500">Connect a phone by USB and approve its trust request, or select an existing iOS simulator or connected Android emulator on this computer’s original host. For another device, register its open control window below. Registered devices are available in the chat’s device menu and Anywhere Access. Start offline simulators on their host before viewing them.</p>
    </div>
    {error && <p role="alert" className="text-amber-800">{error}</p>}
    {notice && <p role="status" className="text-neutral-600">{notice}</p>}
    {!!inventory?.devices.length && <ul aria-label="Assigned devices" className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 px-3">
      {inventory.devices.map(device => {
        const attached = device.kind !== 'laptop';
        const editing = descriptionEdit?.id === device.deviceId;
        return <li key={device.deviceId} className="space-y-2 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-medium">{device.displayName}</span>
              {attached && <span className="ml-2 text-neutral-500">
                {device.availability === 'online' ? 'Connected' : device.availability === 'offline' ? 'Disconnected' : 'Attached'}
                {device.capabilities.includes('screen_view') && !device.capabilities.includes('text_input') ? ' · View only' : ''}
              </span>}
            </div>
            <div className="flex gap-2">
              {!editing && <button type="button" className={buttonClass} disabled={busy || !!descriptionEdit}
                aria-label={'Edit description for ' + device.displayName}
                onClick={() => setDescriptionEdit({ id: device.deviceId, value: device.description ?? '' })}>Edit description</button>}
              {attached && <button type="button" className={buttonClass} disabled={busy || editing}
                aria-label={'Remove ' + device.displayName} onClick={() => void detach(device.deviceId)}>Remove</button>}
            </div>
          </div>
          {editing ? <div className="space-y-2">
            <label className="block text-neutral-600">Description
              <textarea value={descriptionEdit.value} rows={3} maxLength={500} disabled={busy}
                placeholder="What is this device used for?"
                onChange={event => setDescriptionEdit({ id: device.deviceId, value: event.target.value })}
                className="mt-1 block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-900 sm:text-sm" />
            </label>
            <div className="flex gap-2">
              <button type="button" className={buttonClass} disabled={busy} onClick={() => void saveDescription()}>Save</button>
              <button type="button" className={buttonClass} disabled={busy} onClick={() => setDescriptionEdit(undefined)}>Cancel</button>
            </div>
          </div> : <p className="whitespace-pre-wrap break-words text-neutral-600">{device.description || 'No description'}</p>}
        </li>;
      })}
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
    <details className="rounded-xl border border-neutral-200 p-3" onToggle={event => {
      if (event.currentTarget.open && interfaces === undefined) void loadInterfaces();
    }}>
      <summary className="cursor-pointer font-medium text-neutral-800">Register another device</summary>
      <div className="mt-3 space-y-3">
        <p className="leading-5 text-neutral-500">Open the app connected to your printer or other device on this computer, then choose its control window.</p>
        {registrationError && <p role="alert" className="text-amber-800">{registrationError}</p>}
        <label className="block text-neutral-600">Device name
          <input value={deviceName} onChange={event => setDeviceName(event.target.value)} maxLength={120} disabled={busy}
            className="mt-1 block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-900 sm:text-sm" />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-neutral-600">Device type
            <select value={deviceKind} onChange={event => setDeviceKind(event.target.value as 'printer' | 'peripheral')} disabled={busy}
              className="mt-1 block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-900 sm:text-sm">
              <option value="peripheral">Other device</option><option value="printer">Printer</option>
            </select>
          </label>
          <label className="block text-neutral-600">Control window
            <select value={selectedInterface} onChange={event => selectInterface(event.target.value)}
              disabled={busy || interfacesLoading || !interfaces?.length}
              className="mt-1 block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-900 sm:text-sm">
              {!selectedInterface && <option value="">{interfacesLoading ? 'Finding windows…' : 'Select an open window'}</option>}
              {interfaces?.map(view => <option key={windowInterfaceKey(view)} value={windowInterfaceKey(view)}>{view.display_name}</option>)}
            </select>
          </label>
        </div>
        {interfaces?.length === 0 && <p className="leading-5 text-neutral-500">No open control windows found. Open the device’s app, then refresh windows.</p>}
        {selectedView && <p className="leading-5 text-neutral-500">Uses the controls advertised by this window. Expand the device view in a chat to use them.</p>}
        <details className="space-y-2">
          <summary className="cursor-pointer text-neutral-600">Advanced controls</summary>
          <label className="block text-neutral-600">Device key
            <input value={deviceKey || deviceKeyFromName(deviceName)} onChange={event => setDeviceKey(event.target.value)}
              maxLength={80} pattern="[A-Za-z0-9._-]{1,80}" disabled={busy}
              className="mt-1 block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-900 sm:text-sm" />
          </label>
          <p className="leading-5 text-neutral-500">Reuse this key to update the same logical device after its control window changes.</p>
          <label className="block text-neutral-600">Control interface JSON
            <textarea value={controlDeclaration} onChange={event => setControlDeclaration(event.target.value)} rows={8}
              maxLength={16000} disabled={busy || !selectedView} spellCheck={false}
              className="mt-1 block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 font-mono text-xs text-neutral-900" />
          </label>
          <p className="leading-5 text-neutral-500">Declare supported standard inputs and custom key buttons. The device checks the declaration when registering.</p>
        </details>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClass} disabled={busy || interfacesLoading || !selectedView || !deviceName.trim() || !deviceKeyPattern.test(registrationKey)}
            onClick={() => void registerView()}>{busy ? 'Registering…' : 'Register device'}</button>
          <button type="button" className={buttonClass} disabled={busy || interfacesLoading} onClick={() => void loadInterfaces()}>
            {interfacesLoading ? 'Finding windows…' : 'Refresh windows'}
          </button>
        </div>
      </div>
    </details>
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
