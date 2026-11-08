import { reportMobileDevVoice as reportMobileDevDiagnostic } from '../voice/devVoiceDiagnostics';
import { deleteMobileComputer, mobileComputerDeletionAvailable } from './computerDeletion';
import { openComputerPersistence } from './persistence';
import { getLocalComputer } from './localHost';
import { LinuxComputer } from './linuxComputer';
import { AppState, Linking, Platform } from 'react-native';
import { getInitialMobileLaunchURL, mobileBrowserLinkURL, type MobileBrowserLinkRequest } from './browserLinks';
import * as Notifications from 'expo-notifications';
import { isNativeTaskNotification, resolveNativeTaskNotification, selectNativeTaskNotificationTarget, setNativeTaskNotificationAccount, suspendNativeTaskNotifications } from './taskNotifications';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MobileComputersBridge } from '../../host-setup-shared/src/contracts/mobile-computers';
import { parseMobileComputerPageInput, parseMobileComputerSelection } from '../../host-setup-shared/src/contracts/mobile-computers';
import { DEVICE_LOCAL_COMPUTER_SCOPE, openLocalComputerRegistry, type LocalComputerRef, type LocalComputerRegistry } from './computerRegistry';
import { bindNativeCodexAccount } from './provider';
import { linuxPreviewDiagnostic } from './linuxPreviewDiagnostics';

/** Only the native composition supplies the account or device-local scope. */
export function useMobileComputers(accountId: string | null, automatic: boolean, accountReady = false) {
  const [loaded, setLoaded] = useState<{ scope: object; registry: LocalComputerRegistry } | null>(null);
  const [active, setActive] = useState<LocalComputerRef | null>(null);
  const activeComputer = useRef(active); activeComputer.current = active;
  const computerAction = useRef(false);
  const draftPrevious = useRef<{ scope: object; createdId: string; previous: LocalComputerRef | null } | null>(null);
  const [visible, setVisible] = useState(false);
  const visibleRef = useRef(visible); visibleRef.current = visible;
  const editOrigin = useRef<{ scope: object; active: LocalComputerRef | null; visible: boolean } | null>(null);
  const [editRequest, setEditRequest] = useState(0);
  const editSequence = useRef(0);
  const [failure, setFailure] = useState<{ scope: object; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const scope = useRef({ accountId });
  if (scope.current.accountId !== accountId) scope.current = { accountId };
  const accountScope = scope.current;
  const registry = loaded?.scope === accountScope ? loaded.registry : null;
  const automaticAccount = useRef<string | null>(null);
  const explicitSelection = useRef<object | null>(null);
  const registryAttempt = useRef(retry);
  const [browserLinkRevision, setBrowserLinkRevision] = useState(0);
  const [browserLink, setBrowserLink] = useState<{ scope: object; request: MobileBrowserLinkRequest } | null>(null);
  const pendingBrowserLink = useRef<{ scope: object | null; request: MobileBrowserLinkRequest } | null>(null);
  const browserLinkSequence = useRef(0);
  const initialBrowserLinkHandled = useRef(false);
  const lastBrowserLink = useRef({ url: '', at: 0 });
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let alive = true;
    const receive = (address: string | null) => {
      const url = mobileBrowserLinkURL(address);
      if (!alive || !url) return;
      if (lastBrowserLink.current.url === url && Date.now() - lastBrowserLink.current.at < 1000) return;
      lastBrowserLink.current = { url, at: Date.now() };
      pendingBrowserLink.current = { scope: scope.current.accountId ? scope.current : null,
        request: { id: ++browserLinkSequence.current, url } };
      setBrowserLinkRevision(value => value + 1);
    };
    const listener = Linking.addEventListener('url', event => receive(event.url));
    // A warm incoming link wins over a slower initial-link lookup.
    const sequence = browserLinkSequence.current;
    void getInitialMobileLaunchURL().then(address => {
      if (!alive || initialBrowserLinkHandled.current) return;
      initialBrowserLinkHandled.current = true;
      if (browserLinkSequence.current === sequence) receive(address);
    }).catch(() => {});
    return () => { alive = false; listener.remove(); };
  }, []);
  useEffect(() => {
    const pending = pendingBrowserLink.current;
    if (!registry || !pending) return;
    pendingBrowserLink.current = null;
    if (pending.scope && pending.scope !== accountScope) return;
    explicitSelection.current = accountScope;
    void (active ? Promise.resolve(active) : registry.defaultComputer()).then(ref => {
      if (scope.current !== accountScope || pending.request.id !== browserLinkSequence.current) return;
      setEditRequest(0); setActive(ref); setVisible(true);
      setBrowserLink({ scope: accountScope, request: pending.request });
    }).catch(error => {
      if (scope.current === accountScope) setFailure({ scope: accountScope, message: error.message });
    });
  }, [registry, browserLinkRevision]);

  useEffect(() => { linuxPreviewDiagnostic(`visible=${visible};active=${!!active};registry=${!!registry};account=${!!accountId}`); }, [visible, active, registry, accountId]);
  useEffect(() => {
    // Fast Refresh reapplies effects. Keep the admitted registry and selection
    // when neither the account nor an explicit retry changed.
    if (loaded?.scope === accountScope && registryAttempt.current === retry) return;
    registryAttempt.current = retry;
    let alive = true;
    setLoaded(null); setActive(null); setVisible(false); setEditRequest(0); editOrigin.current = null; setFailure(null); automaticAccount.current = null; explicitSelection.current = null;
    bindNativeCodexAccount();
    suspendNativeTaskNotifications();
    if (accountId) void openLocalComputerRegistry(accountId).then(value => {
      if (alive && scope.current === accountScope) setLoaded({ scope: accountScope, registry: value });
    }).catch(failure => {
      if (alive && scope.current === accountScope) {
        setFailure({ scope: accountScope, message: failure.message });
      }
    });
    return () => { alive = false; };
  }, [accountId, retry]);
  useEffect(() => {
    if (!registry) return;
    let alive = true;
    void setNativeTaskNotificationAccount(registry.accountNamespace, registry).catch(error => console.warn('[native-task-notification]', String(error)));
    const receive = async (response: Notifications.NotificationResponse) => {
      if (!isNativeTaskNotification(response.notification.request.content.data)) return;
      const target = await resolveNativeTaskNotification(response, registry).catch(() => null);
      if (!target || !alive || scope.current !== accountScope) return;
      explicitSelection.current = accountScope;
      selectNativeTaskNotificationTarget(target);
      // Keep the mounted host when this receipt targets its existing computer.
      // A fresh registry ref must not reset the task route it just consumed.
      setActive(previous => previous?.id === target.computer.id && previous.accountNamespace === target.computer.accountNamespace ? previous : target.computer);
      setVisible(true);
      await Notifications.clearLastNotificationResponseAsync();
    };
    const listener = Notifications.addNotificationResponseReceivedListener(response => { void receive(response).catch(error => console.warn('[native-task-notification]', String(error)));  });
    void Notifications.getLastNotificationResponseAsync().then(response => { if (response) return receive(response); }).catch(() => {});
    return () => { alive = false; listener.remove(); suspendNativeTaskNotifications(); };
  }, [registry]);
  useEffect(() => {
    // Run definitive revocation after the old registry listener has suspended.
    // Loading/remounting a scope must retain the incoming account's OS notices.
    if (!registry && ((!accountId && accountReady) || failure?.scope === accountScope)) {
      void setNativeTaskNotificationAccount(null).catch(error => console.warn('[native-task-notification]', String(error)));
    }
  }, [registry, accountId, accountReady, failure, accountScope]);
  useEffect(() => {
    if (!automatic || !registry || !accountId || automaticAccount.current === accountId || explicitSelection.current === accountScope) return;
    let alive = true;
    void registry.defaultComputer().then(ref => {
      if (alive && scope.current === accountScope && explicitSelection.current !== accountScope) {
        automaticAccount.current = accountId;
        setActive(ref); setVisible(true);
      }
    }).catch(failure => { if (alive && scope.current === accountScope) setFailure({ scope: accountScope, message: failure.message }); });
    return () => { alive = false; };
  }, [automatic, registry, accountId]);
  const computers = useMemo<MobileComputersBridge | undefined>(() => {
    if (!registry || !accountId) return undefined;
    const current = () => { if (scope.current !== accountScope) throw new Error('Mobile account changed'); };
    const syncCurrent = () => { current(); if (AppState.currentState !== 'active') throw Error('Return to Aglit to resume file synchronization'); };
    let sync: Promise<{ io(input: unknown): Promise<unknown>; binding: { ownerId: string; deviceId: string; profile: string } }> | undefined;
    const getSync = () => sync ??= (active ? Promise.resolve(active) : registry.defaultComputer()).then(async ref => {
      current(); const storage = await openComputerPersistence(ref); current();
      const runtime = await getLocalComputer(ref); current();
      return { io:async (input:unknown)=>{syncCurrent();const result=await runtime.syncStorage(input);syncCurrent();return result;}, binding: { ownerId: ref.accountNamespace, deviceId: storage.deviceId, profile: ref.accountNamespace + ':' + ref.id } };
    });
    return { version: 1, kind: 'mobile-computers',
      ...(accountId !== DEVICE_LOCAL_COMPUTER_SCOPE ? { async syncStorage(input: unknown) {
        try {
          current(); const service = await getSync(); current();
          if (input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).join(',') === 'method' && (input as { method?: unknown }).method === 'binding') {
            reportMobileDevDiagnostic('project-sync-binding-ready');
            return service.binding;
          }
          return await service.io(input);
        } catch (error) {
          reportMobileDevDiagnostic('project-sync-storage-error', {message:error instanceof Error ? error.message : 'Storage unavailable'});
          throw error;
        }
      } } : {}),
      ...(accountId === DEVICE_LOCAL_COMPUTER_SCOPE ? { async signIn() { current(); setVisible(false); } } : {}),
      async create() {
        current();
        if (!LinuxComputer.supportsMultipleComputers) throw new Error('Update the native Linux engine to create an isolated employee');
        if (computerAction.current) throw new Error('Finish the current employee action first');
        computerAction.current = true;
        try {
          const ref = await registry.create(); current();
          editOrigin.current = null;
          draftPrevious.current = { scope: accountScope, createdId: ref.id, previous: activeComputer.current };
          explicitSelection.current = accountScope; setEditRequest(0); setActive(ref); setVisible(true);
        } finally { computerAction.current = false; }
      },
      ...(mobileComputerDeletionAvailable() ? {
        async delete(input: { id: string }) {
          const { id } = parseMobileComputerSelection(input); current();
          if (computerAction.current) throw new Error('Finish the current employee action first');
          computerAction.current = true;
          try {
            await registry.remove(id, deleteMobileComputer); current();
            if (activeComputer.current?.id !== id) return;
            setActive(null);
            const page = await registry.list();
            let next: LocalComputerRef | undefined;
            for (const ref of page.computers) {
              if (ref.id !== id && !await registry.isDeleting(ref.id)) { next = ref; break; }
            }
            if (next) { await registry.select(next); current(); setActive(next); }
            else setVisible(false);
          } finally { computerAction.current = false; }
        },
      } : {}),
      async list(input) {
        const page = parseMobileComputerPageInput(input); current();
        const result = await registry.list(page); current();
        const computers = await Promise.all(result.computers.map(async ref => {
          const deleting = await registry.isDeleting(ref.id);
          return { id: ref.id, name: ref.name, canDelete: mobileComputerDeletionAvailable(), canSelect: !deleting,
            ...(deleting ? {} : await registry.preview(ref)) };
        }));
        current(); return { computers, ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) };
      },
      async edit(input) {
        if (computerAction.current) throw new Error('Finish the current employee action first');
        const { id } = parseMobileComputerSelection(input); current();
        computerAction.current = true;
        try {
          const ref = await registry.get(id); current();
          if (!await registry.isConfigured(ref)) throw new Error('This employee has no saved settings. Open the employee to finish setup.');
          current();
          editOrigin.current ??= { scope: accountScope, active: activeComputer.current, visible: visibleRef.current };
          explicitSelection.current = accountScope;
          setActive(previous => previous?.id === ref.id && previous.accountNamespace === ref.accountNamespace ? previous : ref);
          setEditRequest(++editSequence.current); setVisible(true);
        } finally { computerAction.current = false; }
      },
      async select(input) { if (computerAction.current) throw new Error('Finish the current employee action first'); linuxPreviewDiagnostic('select-requested'); const { id } = parseMobileComputerSelection(input); current(); const selected = await registry.get(id); current(); const ref = await registry.select(selected); current(); editOrigin.current = null; setEditRequest(0); explicitSelection.current = accountScope; setActive(previous => previous?.id === ref.id && previous.accountNamespace === ref.accountNamespace ? previous : ref); setVisible(true); linuxPreviewDiagnostic('select-resolved'); },
    };
  }, [registry, accountId, active]);
  return { computers, editRequest,
    cancelCreation: draftPrevious.current?.scope === accountScope && draftPrevious.current.createdId === active?.id ? () => {
      const previous = draftPrevious.current; if (!previous || previous.scope !== scope.current) return;
      draftPrevious.current = null; setEditRequest(0); setActive(previous.previous); setVisible(Boolean(previous.previous));
    } : undefined, browserLink: browserLink?.scope === accountScope ? browserLink.request : undefined,
    consumeBrowserLink: (id: number) => setBrowserLink(previous => previous?.request.id === id ? null : previous), active: registry ? active : null, visible: !!registry && visible,
    opening: Boolean(automatic && registry && !active && failure?.scope !== accountScope),
    error: failure?.scope === accountScope ? failure.message : '', close: () => {
      linuxPreviewDiagnostic('close-requested');
      const origin = editOrigin.current; editOrigin.current = null; setEditRequest(0);
      if (origin?.scope === accountScope) { setActive(origin.active); setVisible(origin.visible); }
      else setVisible(false);
    },
    leave: () => {
      explicitSelection.current = accountScope;
      editOrigin.current = null; setEditRequest(0); setVisible(false);
    },
    retry: () => setRetry(value => value + 1),
    reopen: registry ? () => {
      setEditRequest(0);
      explicitSelection.current = accountScope;
      void (active ? Promise.resolve(active) : registry.defaultComputer()).then(ref => {
        if (scope.current !== accountScope) return;
        setActive(ref); setVisible(true);
      }).catch(error => {
        if (scope.current === accountScope) setFailure({ scope: accountScope, message: error.message });
      });
    } : undefined,
    async renamed(name: string) { if (!active || !registry || scope.current !== accountScope) throw new Error('Computer closed'); const ref = await registry.rename(active, name); await registry.select(ref); if (draftPrevious.current?.createdId === active.id) draftPrevious.current = null; },
  };
}
