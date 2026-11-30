import { useEffect, useState } from 'react';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { p1_employeeTools } from '../../../generated/tool-client';
import { useNativeLocalDeviceId } from '../../../hooks/useNativeLocalDeviceId';
import { selectEmployeeDeviceInventory } from '../../aglit/employee-device-menu.model';
import { AssignedDevicePicker, AssignedDevicePreview } from './AssignedDevicePicker';
import { composerDeviceState, type ComposerInventory } from './composerDeviceState';

const loading: ComposerInventory = { status: 'loading' };

type Props = {
  employeeId: string;
  deviceId?: string;
  localTransport: boolean;
  onSelect: (deviceId: string) => void;
};

export function ComposerDeviceSelector(props: Props) {
  return <ScopedComposerDeviceSelector key={JSON.stringify([props.employeeId, props.deviceId, props.localTransport])} {...props} />;
}

function ScopedComposerDeviceSelector({ employeeId, deviceId, localTransport, onSelect }: Props) {
  const localDeviceId = useNativeLocalDeviceId();
  const [inventory, setInventory] = useState<ComposerInventory>(loading);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setInventory({ status: 'error', reason: 'The device inventory request timed out.' });
    }, 12_000);
    async function load() {
      try {
        if (!employeeId) throw Error('The selected employee could not be resolved.');
        let devices;
        if (localTransport) {
          const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_DEVICES,
            { input: { employeeId }, signal: controller.signal });
          devices = result.devices;
        } else {
          if (!deviceId) throw Error('No computer address is available for the selected employee.');
          const result = await p1_employeeTools.employee(
            { action: 'list_devices', employee_id: employeeId },
            'Read computers for the selected employee',
            { deviceId, employeeId, persistExecution: false },
          );
          if (!result.success || result.isError) throw Error('The selected computer did not return a signed device inventory.');
          devices = selectEmployeeDeviceInventory(result.data, { employeeId, deviceId });
        }
        if (!controller.signal.aborted) setInventory({ status: 'ready', devices });
      } catch (error) {
        if (!controller.signal.aborted) setInventory({ status: 'error', reason: error instanceof Error ? error.message : 'The inventory request failed.' });
      } finally {
        clearTimeout(timeout);
      }
    }
    void load();
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt, deviceId, employeeId, localTransport]);

  const state = composerDeviceState(inventory, selectedId, deviceId ?? localDeviceId ?? undefined, localDeviceId);
  const notice = state.status === 'error' ? state.reason : state.status === 'empty' ? 'No computers are registered to this employee.' : null;
  const refresh = () => {
    setInventory(loading);
    setAttempt(previous => previous + 1);
  };

  return <AssignedDevicePicker
    devices={state.status === 'device' ? state.devices : []}
    selectedId={state.status === 'device' ? state.selected.deviceId : null}
    onSelect={id => { setSelectedId(id); onSelect(id); }}
    notice={notice}
    onRetry={refresh}
    pending={state.status === 'loading'}
    showDevicePreviews
  >
    {state.status === 'device' ? <>
      <AssignedDevicePreview key={state.selected.deviceId} device={state.selected} />
      <span className="min-w-0 max-w-44">
        <span className="block truncate">{state.selected.displayName}</span>
        <span className="block truncate text-[10px] text-neutral-500">
          {[state.selected.platform, state.isCurrent ? 'Current device' : null].filter(Boolean).join(' · ')}
        </span>
      </span>
    </> : <span className="min-w-0 max-w-56">
      <span className="block">{state.status === 'loading' ? 'Loading computers…' : state.status === 'error' ? 'Could not load computers' : 'No computers found'}</span>
      {notice ? <span className="block truncate text-[10px] text-neutral-500" title={notice}>{notice}</span> : null}
    </span>}
  </AssignedDevicePicker>;
}
