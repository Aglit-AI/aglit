import { isNativeApprovalPausedAction, readApprovalResource, type ApprovalResource } from '@aglit-ai/types';
import { useEffect, useRef, useState } from 'react';
import { runtimeAPI } from '../../../api/runtime-api';
import { pendingApprovalItems } from '../../../utils/pendingApprovalGroups';
import { Dialog } from '../../Dialog';
import { ApprovalResourceAction } from '../ApprovalResourceAction';

type Scope = { employeeId: string; sessionId: string; deviceId: string };
type Intent = Scope & { id: string; revision: number };
type Result = { key: string; resource?: ApprovalResource; error?: string };

declare global {
  interface Window {
    __AGLIT_MOBILE_APPROVAL_RESOURCE__?: Intent;
  }
}

export function MobileApprovalResourceIntent({ employeeId, sessionId, deviceId }: Scope) {
  const [intent, setIntent] = useState<Intent>();
  const [result, setResult] = useState<Result>();
  const lastHandled = useRef<string | undefined>(undefined);
  const key = intent ? `${intent.id}:${intent.revision}` : undefined;

  useEffect(() => {
    function readIntent() {
      const value = window.__AGLIT_MOBILE_APPROVAL_RESOURCE__;
      if (!value || value.employeeId !== employeeId || value.sessionId !== sessionId || value.deviceId !== deviceId ||
          typeof value.id !== 'string' || !value.id || !Number.isSafeInteger(value.revision)) return;
      delete window.__AGLIT_MOBILE_APPROVAL_RESOURCE__;
      const intentKey = `${value.id}:${value.revision}`;
      if (lastHandled.current === intentKey) return;
      lastHandled.current = intentKey;
      setIntent(value);
    }
    window.addEventListener('aglitMobileApprovalResource', readIntent);
    readIntent();
    return () => window.removeEventListener('aglitMobileApprovalResource', readIntent);
  }, [employeeId, sessionId, deviceId]);

  useEffect(() => {
    if (!intent || !key) return;
    const controller = new AbortController();
    const scope = { employeeId, sessionId, deviceId };
    void runtimeAPI.instance.getChat(sessionId, employeeId,
      { includeMessages: false, includeToolExecutions: true, toolExecutionLimit: 1 }, deviceId,
      { revalidateAuthorization: true, timeoutMs: 10_000, signal: controller.signal })
      .then(response => {
        if (controller.signal.aborted) return;
        if (response.success === false || !response.conversation) throw new Error();
        const item = pendingApprovalItems(response.conversation, scope).find(candidate =>
          candidate.approval.id === intent.id && isNativeApprovalPausedAction(candidate.approval));
        const resource = readApprovalResource(item?.approval.approvalResource);
        setResult(resource ? { key, resource } : { key, error: 'This approval resource is no longer available.' });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ key, error: 'Could not verify this approval resource.' });
      });
    return () => controller.abort();
  }, [deviceId, employeeId, intent, key, sessionId]);

  if (!key) return null;
  const current = result?.key === key ? result : undefined;
  return (
    <Dialog isOpen onClose={() => setIntent(undefined)} title="Approval resource" showHeaderIcon={false}>
      {current?.resource ? (
        <ApprovalResourceAction key={key} resource={current.resource} scope={{ employeeId, sessionId, deviceId }}
          openOnMount onLiveOpened={() => setIntent(undefined)} />
      ) : <p role="status" className="text-sm text-neutral-600">{current?.error ?? 'Opening resource…'}</p>}
    </Dialog>
  );
}
