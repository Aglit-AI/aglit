import { useEffect, useMemo, useRef, useState } from 'react';
import type { MobileComputersBridge } from '../../host-setup-shared/src/contracts/mobile-computers';
import { parseMobileComputerPageInput, parseMobileComputerSelection } from '../../host-setup-shared/src/contracts/mobile-computers';
import { openLocalComputerRegistry, type LocalComputerRef, type LocalComputerRegistry } from './computerRegistry';
import { bindNativeCodexAccount } from './provider';
import { linuxPreviewDiagnostic } from './linuxPreviewDiagnostics';

/** Only the native composition supplies the account or device-local scope. */
export function useMobileComputers(accountId: string | null, automatic: boolean) {
  const [loaded, setLoaded] = useState<{ scope: object; registry: LocalComputerRegistry } | null>(null);
  const [active, setActive] = useState<LocalComputerRef | null>(null);
  const [visible, setVisible] = useState(false);
  const [failure, setFailure] = useState<{ scope: object; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const scope = useRef({ accountId });
  if (scope.current.accountId !== accountId) scope.current = { accountId };
  const accountScope = scope.current;
  const registry = loaded?.scope === accountScope ? loaded.registry : null;
  useEffect(() => { linuxPreviewDiagnostic(`visible=${visible};active=${!!active};registry=${!!registry};account=${!!accountId}`); }, [visible, active, registry, accountId]);
  const automaticAccount = useRef<string | null>(null);
  useEffect(() => {
    let alive = true;
    setLoaded(null); setActive(null); setVisible(false); setFailure(null); automaticAccount.current = null;
    bindNativeCodexAccount();
    if (accountId) void openLocalComputerRegistry(accountId).then(value => {
      if (alive && scope.current === accountScope) setLoaded({ scope: accountScope, registry: value });
    }).catch(failure => { if (alive && scope.current === accountScope) setFailure({ scope: accountScope, message: failure.message }); });
    return () => { alive = false; };
  }, [accountId, retry]);
  useEffect(() => {
    if (!automatic || !registry || !accountId || automaticAccount.current === accountId) return;
    automaticAccount.current = accountId;
    let alive = true;
    void registry.defaultComputer().then(ref => {
      if (alive && scope.current === accountScope) { setActive(ref); setVisible(true); }
    }).catch(failure => { if (alive && scope.current === accountScope) setFailure({ scope: accountScope, message: failure.message }); });
    return () => { alive = false; };
  }, [automatic, registry, accountId]);
  const computers = useMemo<MobileComputersBridge | undefined>(() => {
    if (!registry || !accountId) return undefined;
    const current = () => { if (scope.current !== accountScope) throw new Error('Mobile account changed'); };
    return { version: 1, kind: 'mobile-computers',
      async list(input) { const page = parseMobileComputerPageInput(input); current(); const result = await registry.list(page); current();
        return { computers: result.computers.map(({ id, name }) => ({ id, name })), ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) }; },
      async create() { current(); const ref = await registry.create('Lucas'); current(); setActive(ref); setVisible(true); },
      async select(input) { linuxPreviewDiagnostic('select-requested'); const { id } = parseMobileComputerSelection(input); current(); const ref = await registry.get(id); current(); setActive(ref); setVisible(true); linuxPreviewDiagnostic('select-resolved'); },
    };
  }, [registry, accountId]);
  return { computers, active: registry ? active : null, visible: !!registry && visible,
    opening: Boolean(automatic && registry && !active && failure?.scope !== accountScope),
    error: failure?.scope === accountScope ? failure.message : '', close: () => { linuxPreviewDiagnostic('close-requested'); setVisible(false); },
    retry: () => setRetry(value => value + 1),
    reopen: registry && active ? () => setVisible(true) : undefined,
    async renamed(name: string) { if (!active || !registry || scope.current !== accountScope) throw new Error('Computer closed'); await registry.rename(active, name); },
  };
}
