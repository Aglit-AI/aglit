import { useEffect, useState, type RefObject } from 'react';
import type { ProjectSurface } from '@aglit-ai/types';
import { runtimeAPI } from '../../../api/runtime-api';
import { localPageOrigin } from './projectPageRelay';

type Reply = { id: string; answer: string };
type Command = { id: string; operation: string; code?: string };

function send(target: Window, origin: string, command: Command) {
  return new Promise<string>(resolve => {
    const { port1, port2 } = new MessageChannel();
    const finish = (answer: string) => {
      clearTimeout(timer);
      port1.close();
      resolve(answer);
    };
    const timer = setTimeout(() => finish('No response. Check the page before retrying.'), 9000);
    port1.onmessage = ({ data }) => finish(typeof data === 'string' && data.length <= 32000 ? data : 'Invalid response');
    target.postMessage({ ...command, type: 'aglit-project-control' }, origin, [port2]);
  });
}

export function useProjectControl(frame: RefObject<HTMLIFrameElement | null>, local: ProjectSurface['local'],
  session: string | undefined, pageKey: string, hostedPage?: string) {
  const [grant, setGrant] = useState('');
  const [failed, setFailed] = useState(false);
  const [review, setReview] = useState<{ code: string; decide: (ok: boolean) => void }>();
  const [host, setHost] = useState('');
  const hostedOrigin = local && hostedPage?.startsWith('https://') ? new URL(hostedPage).origin : null;
  // Only a cooperating page on the configured origin can answer. A new document needs a fresh grant.
  const [generation, setGeneration] = useState(0);
  const loaded = () => {
    setGrant('');
    setHost('');
    setGeneration(n => n + 1);
  };
  useEffect(() => {
    const target = frame.current?.contentWindow;
    if (!target || !hostedOrigin || !session || !generation) return;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      if (data === 'aglit-project-ready' && frame.current?.contentWindow === target) setHost(pageKey);
      port1.close();
    };
    target.postMessage({ type: 'aglit-project-probe' }, hostedOrigin, [port2]);
    const timeout = window.setTimeout(() => port1.close(), 4000);
    return () => { clearTimeout(timeout); port1.close(); };
  }, [frame, generation, hostedOrigin, pageKey, session]);
  const origin = hostedPage ? (host === pageKey ? hostedOrigin : null) : localPageOrigin(local);
  const key = origin && session ? JSON.stringify([origin, session, pageKey]) : '';
  const enabled = Boolean(key && key === grant);
  const { id, deviceId, employeeId } = local ?? {};
  useEffect(() => {
    if (!enabled || !origin || !session || !id || !deviceId || !employeeId) {
      setGrant('');
      return;
    }
    const token = crypto.randomUUID();
    const exchange = (reply?: Reply, stop = false) => runtimeAPI.instance.readProjectPage(
      { page_id: id, deviceId, employeeId },
      { method: 'HEAD', path: '/', headers: {}, control: { token, session, reply, stop } }
    );
    let closed = false;
    let cancel: (() => void) | undefined;
    const approve = (code: string) => new Promise<boolean>(resolve => {
      const decide = (ok: boolean) => {
        clearTimeout(expiry);
        cancel = undefined;
        setReview(undefined);
        resolve(ok);
      };
      cancel = () => decide(false);
      const expiry = setTimeout(cancel, 15000);
      setReview({ code, decide });
    });
    let timer: number | undefined;
    const hide = () => { if (document.hidden) setGrant(''); };
    document.addEventListener('visibilitychange', hide);
    const poll = async (reply?: Reply) => {
      try {
        const response = await exchange(reply);
        if (closed || document.hidden) return;
        const command: Command | null = JSON.parse(new TextDecoder().decode(
          Uint8Array.from(atob(response.bodyBase64), char => char.charCodeAt(0))));
        if (command) {
          const target = frame.current?.contentWindow;
          if (!target) throw Error('Page closed');
          const allowed = command.operation !== 'evaluate' || await approve(command.code ?? '');
          const answer = allowed && !closed && !document.hidden && target === frame.current?.contentWindow
            ? await send(target, origin, command) : 'JavaScript declined or approval expired';
          if (!closed) void poll({ id: command.id, answer });
        } else timer = window.setTimeout(() => void poll(), 150);
      } catch {
        if (!closed) { setFailed(true); setGrant(''); }
      }
    };
    void poll();
    return () => {
      closed = true;
      cancel?.();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', hide);
      void exchange(undefined, true).catch(() => {});
    };
  }, [enabled, key, origin, session, id, deviceId, employeeId, frame]);
  return { loaded, available: Boolean(key), enabled, failed, review, toggle: () => {
    setFailed(false);
    setGrant(enabled ? '' : key);
  } };
}
