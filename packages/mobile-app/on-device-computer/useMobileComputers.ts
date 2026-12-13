import { recordNativeComputerSync } from './nativeComputerDiagnostics';
import { recordNativeComputerSelection } from './nativeComputerDiagnostics';
import { reportMobileDevVoice as reportMobileDevDiagnostic } from '../voice/devVoiceDiagnostics';
import { deleteMobileComputer, mobileComputerDeletionAvailable } from './computerDeletion';
import { openComputerPersistence } from './persistence';
import { getLocalComputer, retireLocalComputerForAdmission } from './localHost';
import { LinuxComputer } from './linuxComputer';
import { DEVICE_LOCAL_NAMESPACE, nativeComputerIssuer, readGuestAdmissionIntent, readGuestComputerClaim, readProviderHomeClaim, type GuestAdmissionIntent, type VerifiedComputerAccount } from './nativeGuestAdmission';
import { AppState, Linking, Platform } from 'react-native';
import { getInitialMobileLaunchURL, mobileBrowserLinkURL, type MobileBrowserLinkRequest } from './browserLinks';
import type { NotificationResponse } from 'expo-notifications';
import { resolveNativeTaskNotification, selectNativeTaskNotificationTarget, setNativeTaskNotificationAccount, suspendNativeTaskNotifications } from './taskNotifications';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseMobileComputerPageInput, parseMobileComputerSelection } from '../../host-setup-shared/src/contracts/mobile-computers';
import { DEVICE_LOCAL_COMPUTER_SCOPE, computerStorageBinding, openLocalComputerRegistry, SharedDeviceLocalProviderHome, type LocalComputerRef, type LocalComputerRegistry } from './computerRegistry';
import { bindNativeCodexAccount, invalidateNativeCodexAccount } from './provider';
import { linuxPreviewDiagnostic } from './linuxPreviewDiagnostics';
import type { NativeMobileComputersBridge } from './computerDocumentBridge';

/** Only the native composition supplies the account or device-local scope. */
export function useMobileComputers(accountId: string | null, automatic: boolean, accountReady = false, verifiedAccount?: VerifiedComputerAccount, reopenId?: string) {
  const [loaded, setLoaded] = useState<{ scope: object; registry: LocalComputerRegistry } | null>(null);
  const [seed, setSeed] = useState<{ registry: LocalComputerRegistry; verifiedAccountKey: string; ref: LocalComputerRef } | null>(null);
  const [active, setActive] = useState<LocalComputerRef | null>(null);
  const activeComputer = useRef(active); activeComputer.current = active;
  const computerAction = useRef(false);
  const draftPrevious = useRef<{ scope: object; createdId: string; previous: LocalComputerRef | null; visible: boolean; route?: string } | null>(null);
  const restoredCreationRoute = useRef<{ scope: object; computerId: string; route: string } | null>(null);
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
  const authority = useRef(verifiedAccount); authority.current = verifiedAccount;
  const verifiedAccountKey = verifiedAccount ? JSON.stringify([verifiedAccount.accountId, verifiedAccount.issuer]) : '';
  const claimComputer = useCallback(async (request: GuestAdmissionIntent) => {
    const original = authority.current;
    if (!registry || !original || original.accountId !== accountId || accountId === DEVICE_LOCAL_COMPUTER_SCOPE) throw new Error('A verified native account is required');
    const current = () => {
      original.assertCurrent();
      if (scope.current !== accountScope || authority.current?.accountId !== original.accountId || authority.current.issuer !== original.issuer) throw new Error('Native computer account changed');
    };
    current();
    if (request.expectedOwnerNamespace && request.expectedOwnerNamespace !== registry.accountNamespace) throw new Error('Native computer account changed');
    const claim = await readGuestComputerClaim(request.id); current();
    if (claim && (claim.ownerNamespace !== registry.accountNamespace || claim.issuer !== original.issuer || claim.nonce !== request.nonce)) throw new Error('This employee already belongs to an account');
    const home = await readProviderHomeClaim(request.providerNamespace); current();
    if (home && (home.ownerNamespace !== registry.accountNamespace || home.issuer !== original.issuer)) throw new Error('This provider home already belongs to an account');
    if (!claim && !home) {
      const guests = await openLocalComputerRegistry(DEVICE_LOCAL_COMPUTER_SCOPE); current();
      const source = await guests.get(request.id); current();
      if (source.createdAt !== request.createdAt) throw new Error('Original native employee changed');
    }
    let admittedAlias = false;
    if (claim && home && await registry.has(request.id)) {
      current();
      const existing = await registry.get(request.id); current();
      const binding = computerStorageBinding(existing);
      if (existing.accountNamespace !== registry.accountNamespace || existing.createdAt !== request.createdAt || !binding.deviceLocalOrigin || binding.providerNamespace !== request.providerNamespace || binding.ownerIssuer !== original.issuer) throw new Error('Native employee account alias changed');
      admittedAlias = true;
    }
    if (!admittedAlias) {
      await retireLocalComputerForAdmission(DEVICE_LOCAL_NAMESPACE + ':' + request.id, () => {
        current();
        invalidateNativeCodexAccount(request.providerNamespace);
      }); current();
    }
    const ref = await registry.admitDeviceLocalComputer(request, {...original, assertCurrent: current}); current();
    editOrigin.current = null; setEditRequest(0); explicitSelection.current = accountScope;
    setActive(ref); setVisible(true);
    return ref;
  }, [registry, accountId, accountScope]);
  const prepareSignIn = useCallback(async () => {
    if (accountId !== DEVICE_LOCAL_COMPUTER_SCOPE || !registry || !activeComputer.current) return;
    const original = activeComputer.current;
    const current = () => { if (scope.current !== accountScope || activeComputer.current !== original) throw new Error('Original phone employee changed'); };
    const configured = await registry.isConfigured(original);
    current();
    if (!configured) return;
    try {
      await registry.prepareDeviceLocalAdmission(original, nativeComputerIssuer(), current);
    } catch (error) {
      if (!(error instanceof SharedDeviceLocalProviderHome)) throw error;
      // Account sign-in may proceed without transferring either employee's provider home.
      // Preserve any earlier admission journal for its original continuation.
      const pending = await readGuestAdmissionIntent();
      current();
      if (pending) throw error;
    }
  }, [registry, accountId, accountScope]);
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
    if (!registry || !verifiedAccountKey || accountId === DEVICE_LOCAL_COMPUTER_SCOPE) return;
    let alive = true;
    void (async () => {
      const request = await readGuestAdmissionIntent();
      if (!alive || scope.current !== accountScope || !request || computerAction.current) return;
      computerAction.current = true;
      try { await claimComputer(request); }
      finally { computerAction.current = false; }
    })().catch(error => { if (alive && scope.current === accountScope) setFailure({scope: accountScope, message: error.message}); });
    return () => { alive = false; };
  }, [registry, accountId, accountScope, verifiedAccountKey, claimComputer]);
  useEffect(() => {
    if (!registry) return;
    void setNativeTaskNotificationAccount(registry.accountNamespace, registry).catch(error => console.warn('[native-task-notification]', String(error)));
    return suspendNativeTaskNotifications;
  }, [registry]);
  const receiveTaskNotification = useMemo(() => {
    if (!registry) return undefined;
    const handled = new Set<string>();
    return async (response: NotificationResponse): Promise<boolean> => {
      const identifier = response.notification.request.identifier;
      if (scope.current !== accountScope || handled.has(identifier)) return false;
      const target = await resolveNativeTaskNotification(response, registry).catch(() => null);
      if (!target || scope.current !== accountScope || handled.has(identifier)) return false;
      handled.add(identifier);
      if (handled.size > 64) handled.delete(handled.values().next().value!);
      explicitSelection.current = accountScope;
      selectNativeTaskNotificationTarget(target);
      // Keep the mounted host when this receipt targets its existing computer.
      // A fresh registry ref must not reset the task route it just consumed.
      setActive(previous => previous?.id === target.computer.id && previous.accountNamespace === target.computer.accountNamespace ? previous : target.computer);
      setVisible(true);
      return true;
    };
  }, [registry, accountScope]);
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
  useEffect(() => {
    if (automatic || !registry || !reopenId || explicitSelection.current === accountScope) return;
    let cancelled = false;
    void (async () => {
      // Verify the exact original computer without allocating a default or
      // claiming a guest. A notification or manual selection always wins.
      const ref = await registry.find(reopenId);
      if (!ref || !await registry.isConfigured(ref) || cancelled || scope.current !== accountScope ||
          explicitSelection.current === accountScope || computerAction.current) return;
      explicitSelection.current = accountScope;
      setActive(ref); setVisible(true);
    })().catch(() => { /* Missing or inaccessible computer: retain the remote picker. */ });
    return () => { cancelled = true; };
  }, [automatic, registry, reopenId, accountScope]);
  const readPhoneEmployee = useCallback(async () => {
    if (!registry || !accountId) throw new Error('This phone employee is not available yet');
    const current = () => { if (scope.current !== accountScope) throw new Error('Mobile account changed'); };
    const owned = await registry.list({ limit: 100 }); current();
    let ownedDefault: LocalComputerRef | undefined;
    for (const candidate of owned.computers) {
      if (await registry.isDeleting(candidate.id)) continue;
      current();
      ownedDefault = await registry.defaultComputer(); current();
      break;
    }
    const owner = authority.current;
    if (ownedDefault && (accountId === DEVICE_LOCAL_COMPUTER_SCOPE || owner?.accountId !== accountId ||
      await registry.isConfigured(ownedDefault))) {
      current();
      return { ref: ownedDefault, source: registry };
    }
    if (accountId !== DEVICE_LOCAL_COMPUTER_SCOPE && owner?.accountId === accountId) {
      owner.assertCurrent();
      const guests = await openLocalComputerRegistry(DEVICE_LOCAL_COMPUTER_SCOPE); current();
      const available = await guests.list({ limit: 100 }); current(); owner.assertCurrent();
      for (const ref of available.computers) {
        if (await guests.isDeleting(ref.id) || !await guests.isConfigured(ref)) continue;
        current(); owner.assertCurrent();
        return { ref, source: guests };
      }
    }
    const ref = ownedDefault ?? await registry.defaultComputer(); current();
    return { ref, source: registry };
  }, [registry, accountId, accountScope]);
  useEffect(() => {
    if (!registry) { setSeed(null); return; }
    let alive = true;
    void readPhoneEmployee().then(async ({ ref, source }) => {
      const configured = await source.isConfigured(ref);
      if (!alive || scope.current !== accountScope) return;
      setSeed(configured ? { registry, verifiedAccountKey, ref } : null);
      const owner = authority.current;
      if (!configured || automatic || source !== registry || !owner || owner.accountId !== accountId) return;
      owner.assertCurrent();
      setActive(previous => previous ?? ref);
    }).catch(() => {});
    return () => { alive = false; };
  }, [registry, readPhoneEmployee, verifiedAccountKey, automatic, accountId, accountScope]);
  const computers = useMemo<NativeMobileComputersBridge | undefined>(() => {
    if (!registry || !accountId) return undefined;
    const current = () => { if (scope.current !== accountScope) throw new Error('Mobile account changed'); };
    const syncCurrent = () => { current(); if (AppState.currentState !== 'active') throw Error('Return to Aglit to resume file synchronization'); };
    let sync: Promise<{ io(input: unknown): Promise<unknown>; binding: { ownerId: string; deviceId: string; profile: string } }> | undefined;
    const getSync = () => sync ??= (active ? Promise.resolve(active) : registry.defaultComputer()).then(async ref => {
      current(); const storage = await openComputerPersistence(ref); current();
      const runtime = await getLocalComputer(ref); current();
      return { io:async (input:unknown)=>{syncCurrent();const result=await runtime.syncStorage(input);syncCurrent();return result;}, binding: { ownerId: ref.accountNamespace, deviceId: storage.deviceId, profile: ref.accountNamespace + ':' + ref.id } };
    });
    const initial = seed?.registry === registry && seed.verifiedAccountKey === verifiedAccountKey ? seed.ref : undefined;
    const localEmployee = initial && { id: initial.id, name: initial.name };
    return { version: 1, kind: 'mobile-computers',
      ...(localEmployee ? { initialLocalEmployee: localEmployee } : {}),
      ...(accountId !== DEVICE_LOCAL_COMPUTER_SCOPE ? { async syncStorage(input: unknown) {
        try {
          current(); const service = await getSync(); current();
          if (input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).join(',') === 'method' && (input as { method?: unknown }).method === 'binding') {
            recordNativeComputerSync('binding-ready');
            reportMobileDevDiagnostic('project-sync-binding-ready');
            return service.binding;
          }
          return await service.io(input);
        } catch (error) {
          recordNativeComputerSync('binding-failed');
          reportMobileDevDiagnostic('project-sync-storage-error', {message:error instanceof Error ? error.message : 'Storage unavailable'});
          throw error;
        }
      } } : {}),
      ...(accountId === DEVICE_LOCAL_COMPUTER_SCOPE ? { async signIn() { current(); setVisible(false); } } : {}),
      async create(originUrl) {
        current();
        if (!LinuxComputer.supportsMultipleComputers) throw new Error('Update the native Linux engine to create an isolated employee');
        if (computerAction.current) throw new Error('Finish the current employee action first');
        computerAction.current = true;
        try {
          const origin = { previous: activeComputer.current, visible: visibleRef.current, route: originUrl };
          const ref = await registry.create(); current();
          editOrigin.current = null;
          draftPrevious.current = { scope: accountScope, createdId: ref.id, ...origin };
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
        if (page.cursor) return { computers: [] };
        const { ref, source } = await readPhoneEmployee(); current();
        const configured = await source.isConfigured(ref); current();
        const preview = configured ? await source.preview(ref) : undefined; current();
        if (source !== registry) {
          const owner = authority.current;
          if (owner?.accountId !== accountId) throw new Error('Mobile account changed');
          owner.assertCurrent();
        }
        return { computers: [{ id: ref.id, name: configured ? ref.name : 'Set up this phone', ...preview }] };
      },
      async listOther(input) {
        const { cursor } = parseMobileComputerPageInput(input); current();
        const { ref: primary } = await readPhoneEmployee(); current();
        const owned = await registry.list({ limit: 100, includeRetired: true }); current();
        const candidates = new Map(owned.computers.map(ref => [ref.id, { ref, source: registry }]));
        const owner = authority.current;
        if (accountId !== DEVICE_LOCAL_COMPUTER_SCOPE && owner?.accountId === accountId) {
          owner.assertCurrent();
          const guests = await openLocalComputerRegistry(DEVICE_LOCAL_COMPUTER_SCOPE); current();
          const available = await guests.list({ limit: 100, includeRetired: true }); current(); owner.assertCurrent();
          for (const ref of available.computers) if (!candidates.has(ref.id)) candidates.set(ref.id, { ref, source: guests });
        }
        const rows = [...candidates.values()].filter(({ ref }) => ref.id !== primary.id && (!cursor || ref.id > cursor))
          .sort((left, right) => left.ref.id.localeCompare(right.ref.id));
        const page = rows.slice(0, 25);
        const computers = await Promise.all(page.map(async ({ ref, source }) => {
          const deleting = await source.isDeleting(ref.id);
          return { id: ref.id, name: ref.name, canDelete: source === registry && mobileComputerDeletionAvailable(), canSelect: !deleting,
            ...(deleting ? {} : await source.preview(ref)) };
        }));
        current();
        if (page.some(({ source }) => source !== registry)) {
          if (authority.current?.accountId !== accountId) throw new Error('Mobile account changed');
          authority.current.assertCurrent();
        }
        return { computers, ...(rows.length > page.length ? { nextCursor: page[page.length - 1].ref.id } : {}) };
      },
      async edit(input) {
        if (computerAction.current) throw new Error('Finish the current employee action first');
        const { id } = parseMobileComputerSelection(input); current();
        computerAction.current = true;
        try {
          const ref = await registry.find(id) ?? await registry.defaultComputer(); current();
          if (!await registry.isConfigured(ref)) throw new Error('This employee has no saved settings. Open the employee to finish setup.');
          current();
          editOrigin.current ??= { scope: accountScope, active: activeComputer.current, visible: visibleRef.current };
          explicitSelection.current = accountScope;
          setActive(previous => previous?.id === ref.id && previous.accountNamespace === ref.accountNamespace ? previous : ref);
          setEditRequest(++editSequence.current); setVisible(true);
        } finally { computerAction.current = false; }
      },
      async select(input) {
        if (computerAction.current) throw new Error('Finish the current employee action first');
        const {id} = parseMobileComputerSelection(input); current();
        computerAction.current = true;
        let owned = false;
        const diagnostic = (phase:'received'|'guest-link'|'linked'|'selected'|'failed') => recordNativeComputerSelection({phase,
          owned,deviceLocalScope:accountId === DEVICE_LOCAL_COMPUTER_SCOPE,verifiedOwner:Boolean(authority.current)});
        try {
          const saved = await registry.find(id); current();
          owned = saved !== null; diagnostic('received');
          const owner = authority.current;
          if (!saved && accountId !== DEVICE_LOCAL_COMPUTER_SCOPE && owner?.accountId === accountId) {
            owner.assertCurrent();
            const guests = await openLocalComputerRegistry(DEVICE_LOCAL_COMPUTER_SCOPE); current();
            const source = await guests.find(id); current();
            if (source) {
              diagnostic('guest-link');
              const request = await guests.prepareDeviceLocalAdmission(source, owner.issuer, () => {current(); owner.assertCurrent();}, registry.accountNamespace); current();
              await claimComputer(request); diagnostic('linked'); return;
            }
          }
          const selected = saved ?? await registry.defaultComputer(); current();
          const ref = await registry.select(selected); current();
          editOrigin.current = null; setEditRequest(0); explicitSelection.current = accountScope;
          setActive(previous => previous?.id === ref.id && previous.accountNamespace === ref.accountNamespace ? previous : ref); setVisible(true);
          linuxPreviewDiagnostic('select-resolved'); diagnostic('selected');
        } catch (error) { diagnostic('failed'); throw error; } finally { computerAction.current = false; }
      },
    };
  }, [registry, accountId, active, accountScope, verifiedAccountKey, claimComputer, readPhoneEmployee, seed]);
  useEffect(() => {
    const restored = restoredCreationRoute.current;
    if (restored && (restored.scope !== accountScope || restored.computerId !== active?.id)) {
      restoredCreationRoute.current = null;
    }
  }, [accountScope, active?.id]);
  const restored = restoredCreationRoute.current;
  const leave = useCallback(() => {
    if (scope.current !== accountScope) return;
    explicitSelection.current = accountScope;
    editOrigin.current = null; setEditRequest(0); setVisible(false);
  }, [accountScope]);
  return { computers, editRequest, prepareSignIn, receiveTaskNotification,
    restoredCreationRoute: restored?.scope === accountScope && restored.computerId === active?.id ? restored.route : undefined,
    cancelCreation: draftPrevious.current?.scope === accountScope && draftPrevious.current.createdId === active?.id ? () => {
      const previous = draftPrevious.current;
      if (!previous || previous.scope !== scope.current || previous.scope !== accountScope ||
          previous.createdId !== active?.id || previous.createdId !== activeComputer.current?.id) return;
      restoredCreationRoute.current = previous.visible && previous.previous && previous.route
        ? { scope: accountScope, computerId: previous.previous.id, route: previous.route } : null;
      draftPrevious.current = null; setEditRequest(0); setActive(previous.previous); setVisible(previous.visible);
    } : undefined, browserLink: browserLink?.scope === accountScope ? browserLink.request : undefined,
    consumeBrowserLink: (id: number) => setBrowserLink(previous => previous?.request.id === id ? null : previous), active: registry ? active : null, visible: !!registry && visible,
    opening: Boolean(automatic && registry && !active && failure?.scope !== accountScope),
    error: failure?.scope === accountScope ? failure.message : '', close: () => {
      linuxPreviewDiagnostic('close-requested');
      const origin = editOrigin.current; editOrigin.current = null; setEditRequest(0);
      if (origin?.scope === accountScope) { setActive(origin.active); setVisible(origin.visible); }
      else setVisible(false);
    },
    leave,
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
