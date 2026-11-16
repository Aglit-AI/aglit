import { useEffect, useRef } from 'react';
import { PUBLIC_CHAT_AUTH_CHANGED_EVENT } from '../../config/api-auth-storage';
import { mountPasswordList } from './password-list';
import { listAgentPasswords, revealSettingsPassword, updateSettingsPassword } from './password-settings-source';

export function AgentPasswordSettings({ employeeId, deviceId }: { employeeId: string; deviceId?: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const controller = new AbortController();
    mountPasswordList(element, {
      signal: controller.signal,
      load: signal => listAgentPasswords({ employeeId, deviceId }, signal),
      reveal: revealSettingsPassword,
      update: updateSettingsPassword,
    });
    const close = () => { controller.abort(); element.replaceChildren(); };
    window.addEventListener(PUBLIC_CHAT_AUTH_CHANGED_EVENT, close, { signal: controller.signal });
    return close;
  }, [employeeId, deviceId]);
  return <div ref={host} className="text-[13px]" />;
}
