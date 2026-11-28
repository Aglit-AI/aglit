import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';
import { parseCustomerLocalOsPrincipal, type CustomerLocalOsPrincipal } from './customer-local-os-owner';
import { validateLocalMacGuestOptions, type LocalMacGuestOptions } from './local-mac-guest';
import { validateCustomerMacFactoryRuntimeProvenance, type CustomerMacFactoryRuntimeProvenance } from '../../host-app/electron/customer-mac-factory-runtime-handoff';
import { parseCustomerVendorProvenance, type CustomerMacVendorProvenance } from '../../host-app/electron/customer-mac-vendor-contract';
import {
  customerGuestSshOptions,
  type CustomerGuestActivation,
  type CustomerGuestArtifact,
  type CustomerGuestAuthority,
  type CustomerGuestOwnedVm,
} from '../../host-app/electron/customer-mac-guest-provisioning';

/** Native custody supplies this only after owner, restore, SSH enrollment and publisher verification.
 * No renderer request, setup inspection lease, or claimed role can supply these bindings.
 */
export interface NativeCustomerGuestEnrollment {
  readonly owner: Readonly<CustomerLocalOsPrincipal>;
  readonly hostEnrollmentId: string;
  readonly restoreId: string;
  /** Required for legacy IPSW enrollment only; factory provenance is distinct. */
  readonly restoreSha256?: string;
  readonly factoryProvenance?: Readonly<CustomerMacFactoryRuntimeProvenance>;
  readonly vendorProvenance?: Readonly<CustomerMacVendorProvenance>;
  readonly revision: string;
  readonly options: Readonly<LocalMacGuestOptions>;
  readonly artifact: Readonly<CustomerGuestArtifact>;
  readonly publisherTeamId: string;
  readonly expiresAt: number;
}
export interface NativeCustomerGuestCustody {
  /** Reads canonical native enrollment and verifies its provenance and signed publisher artifact. */
  resolve(vmId: string): Promise<NativeCustomerGuestEnrollment>;
  /** Revalidates exact local OS session, physical host, restore, SSH trust, revision and publisher. */
  assertLive(enrollment: Readonly<NativeCustomerGuestEnrollment>): Promise<void>;
  /** Separate native activation dialog; a setup-window inspection lease is insufficient. */
  confirmActivation(enrollment: Readonly<NativeCustomerGuestEnrollment>): Promise<boolean>;
  onRevoked(enrollment: Readonly<NativeCustomerGuestEnrollment>, revoke: () => void): () => void;
  install(enrollment: Readonly<NativeCustomerGuestEnrollment>, ssh: readonly string[], destination: string, signal: AbortSignal): Promise<void>;
  /** Cleanup-only capability retained for the original enrolled transport, even after revocation. */
  stop(enrollment: Readonly<NativeCustomerGuestEnrollment>, ssh: readonly string[], destination: string): Promise<void>;
  isPreservedHostUpdate?(enrollment:Readonly<NativeCustomerGuestEnrollment>):boolean;
  completeHostUpdate?(enrollment:Readonly<NativeCustomerGuestEnrollment>):Promise<void>;
  isWarmHostUpdate?(enrollment:Readonly<NativeCustomerGuestEnrollment>):boolean;
  detachForHostUpdate?(enrollment:Readonly<NativeCustomerGuestEnrollment>):Promise<void>;
  ownedVm?(enrollment: Readonly<NativeCustomerGuestEnrollment>): Promise<CustomerGuestOwnedVm | undefined>;
}

const nativeFactoryActivations=new WeakSet<CustomerGuestActivation>();
export const isNativeCustomerFactoryActivation=(value:unknown):value is CustomerGuestActivation=>typeof value==='object'&&value!==null&&nativeFactoryActivations.has(value as CustomerGuestActivation);

/** Converts native custody into the controller's live, revocable activation capability. */
export class NativeCustomerMacGuestAuthority implements CustomerGuestAuthority {
  constructor(private readonly custody: NativeCustomerGuestCustody, private readonly clock = Date.now) {}

  async resolve(request: Readonly<LocalMacGuestOptions>): Promise<CustomerGuestActivation> {
    const options = validateLocalMacGuestOptions(request);
    const resolved = await this.custody.resolve(options.vmId);
    const canonical = validateLocalMacGuestOptions(resolved.options);
    const enrollment: Readonly<NativeCustomerGuestEnrollment> = Object.freeze({
      ...resolved, owner: parseCustomerLocalOsPrincipal(resolved.owner), options: Object.freeze(canonical),
      artifact: Object.freeze({ ...resolved.artifact }),
    });
    const present = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
    if (![enrollment.owner.installationId, enrollment.owner.nativeSessionId,
          enrollment.hostEnrollmentId, enrollment.restoreId, enrollment.revision].every(present) ||
        enrollment.owner.hostBinding !== enrollment.hostEnrollmentId ||
        !present(enrollment.artifact.file) || !isAbsolute(enrollment.artifact.file) ||
        !/^[a-f0-9]{64}$/.test(enrollment.artifact.sha256) ||
        !/^[A-Z0-9]{10}$/.test(enrollment.publisherTeamId) ||
        !Number.isSafeInteger(enrollment.expiresAt) ||
        Object.keys(options).some(key => options[key as keyof LocalMacGuestOptions] !== canonical[key as keyof LocalMacGuestOptions])) {
      throw new Error('Native customer guest enrollment does not match this activation');
    }
    if (enrollment.vendorProvenance !== undefined) {
      const provenance = parseCustomerVendorProvenance(enrollment.vendorProvenance);
      if(enrollment.restoreSha256 !== undefined || enrollment.factoryProvenance !== undefined ||
          provenance.restoreId !== enrollment.restoreId || provenance.vmId !== canonical.vmId)
        throw new Error('Native vendor provenance differs from this activation');
    } else if (enrollment.factoryProvenance !== undefined) {
      const provenance = validateCustomerMacFactoryRuntimeProvenance(enrollment.factoryProvenance);
      if (enrollment.restoreSha256 !== undefined || provenance.cloneId !== enrollment.restoreId || provenance.vmId !== canonical.vmId)
        throw new Error('Native factory provenance differs from this activation');
    } else if (typeof enrollment.restoreSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(enrollment.restoreSha256)) {
      throw new Error('Original IPSW restore provenance required');
    }
    const listeners = new Set<() => void>();
    let revoked = false;
    let closed = false;let preservedForHostUpdate=false;
    let closing: Promise<void> | undefined;
    let transport: { ssh: readonly string[]; destination: string } | undefined;
    let installation: Promise<void> | undefined;
    const installationAbort = new AbortController();
    let unsubscribe = () => {};
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let ownedVm: CustomerGuestOwnedVm | undefined;
    const revoke = () => {
      if (revoked) return;
      revoked = true;
      if (expiryTimer) clearTimeout(expiryTimer);
      expiryTimer = undefined;
      installationAbort.abort();
      for (const listener of listeners) {
        try { listener(); } catch { /* every subscriber must receive cancellation */ }
      }
    };
    const assertLive = async () => {
      try {
        const now = this.clock();
        if (closed || revoked || !Number.isSafeInteger(now) || now >= enrollment.expiresAt)
          throw new Error('Native customer guest activation revoked');
        await this.custody.assertLive(enrollment);
        const after = this.clock();
        if (closed || revoked || !Number.isSafeInteger(after) || after >= enrollment.expiresAt)
          throw new Error('Native customer guest activation revoked');
      } catch (error) {
        revoke();
        throw error;
      }
    };
    try {
      unsubscribe = this.custody.onRevoked(enrollment, revoke);
      await assertLive();
      ownedVm = await this.custody.ownedVm?.(enrollment);
      if (Boolean(enrollment.factoryProvenance || enrollment.vendorProvenance) !== Boolean(ownedVm)) throw new Error('Original native VM lifecycle required');
      await assertLive();
      if (!await this.custody.confirmActivation(enrollment)) throw new Error('Customer guest activation denied');
      // Confirmation can span logout, enrollment replacement, or publisher revocation.
      await assertLive();
    } catch (error) {
      revoked = true;
      unsubscribe();
      throw error;
    }
    // Expiry must interrupt pending installation even when no further API call occurs.
    const armExpiry = () => {
      const now = this.clock();
      if (!Number.isSafeInteger(now) || now >= enrollment.expiresAt) { revoke(); return; }
      expiryTimer = setTimeout(armExpiry, Math.min(enrollment.expiresAt - now, 2_147_483_647));
      expiryTimer.unref();
    };
    armExpiry();
    const activation:CustomerGuestActivation = {
      options: enrollment.options,
      ...(ownedVm ? { ownedVm: Object.freeze({
        privateAddress: async (signal: AbortSignal) => { await assertLive(); if (signal.aborted) throw new Error('Original factory activation cancelled');
          const ip = await ownedVm!.privateAddress(signal); await assertLive(); return ip; },
        stopOriginal: () => ownedVm!.stopOriginal(),
        ...(ownedVm.shutdownOriginal?{shutdownOriginal:()=>ownedVm!.shutdownOriginal!()}:{}),
        ...(ownedVm.suspendOriginal?{suspendOriginal:()=>ownedVm!.suspendOriginal!()}:{}),
      }) } : {}),
      assertLive,
      ...(ownedVm&&this.custody.completeHostUpdate?{completeHostUpdate:()=>this.custody.completeHostUpdate!(enrollment)}:{}),
      ...(ownedVm&&this.custody.isWarmHostUpdate?.(enrollment)?{warmForHostUpdate:true as const}:{}),
      onRevoked: callback => {
        listeners.add(callback);
        if (revoked || closed) callback();
        return () => { listeners.delete(callback); };
      },
      install: async (ssh, destination, signal) => {
        const at = destination.indexOf('@');
        const ip = destination.slice(at + 1);
        const expected = customerGuestSshOptions(canonical, 'bootstrap');
        if (installation || transport || signal.aborted || at < 1 ||
            destination.slice(0, at) !== canonical.sshUser || isIP(ip) !== 4 ||
            !(ip.startsWith('10.') || ip.startsWith('192.168.')) ||
            ssh.length !== expected.length || ssh.some((value, index) => value !== expected[index])) {
          throw new Error('Customer guest install requires its original enrolled SSH transport');
        }
        const abort = () => installationAbort.abort();
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        installation = (async () => {
          try {
            await assertLive();
            if (installationAbort.signal.aborted) throw new Error('Customer guest activation revoked');
            // Retain cleanup before installation; partial installs need cleanup after revocation.
            transport = { ssh: Object.freeze([...ssh]), destination };
            await this.custody.install(enrollment, transport.ssh, destination, installationAbort.signal);
            await assertLive();
          } finally { signal.removeEventListener('abort', abort); }
        })();
        return installation;
      },
      ...(ownedVm&&this.custody.detachForHostUpdate?{detachForHostUpdate:async()=>{
        if(closed||preservedForHostUpdate)throw new Error('Original native update already detached');
        await assertLive();await this.custody.detachForHostUpdate!(enrollment);preservedForHostUpdate=true;
      }}:{}),
      close: (intent) => {
        if (closing) return closing;
        closed = true;
        revoke();
        unsubscribe();
        listeners.clear();
        closing = (async () => {
          // Installation must settle before cleanup: otherwise a late bootstrap can restart
          // the service after logout/Stop has already returned. Preserve the install error
          // for its caller, while still cleaning up the original transport on close.
          try { await installation; } catch { /* cleanup also covers failed partial installs */ }
          const preserving=Boolean(enrollment.vendorProvenance)&&intent!=='user-stop'&&intent!=='host-close'||preservedForHostUpdate||this.custody.isPreservedHostUpdate?.(enrollment)===true;
          if(!preserving&&intent==='host-close'&&ownedVm){
            try{if(!ownedVm.suspendOriginal)throw new Error('Native mini computer suspension is unavailable; running work is preserved');await ownedVm.suspendOriginal();}
            catch(error){closing=undefined;throw error;}
          }else if(!preserving&&intent==='user-stop'&&ownedVm?.shutdownOriginal){
            // Leave guest applications running until the authenticated OS shutdown.
            // A failed normal shutdown must never fall through to forced cleanup.
            try{await ownedVm.shutdownOriginal();}
            catch(error){closing=undefined;throw error;}
          }else{
            try { if (transport&&!preserving) await this.custody.stop(enrollment, transport.ssh, transport.destination); }
            finally { if(!preserving)await ownedVm?.stopOriginal(); }
          }
        })();
        return closing;
      },
    };
    if(ownedVm)nativeFactoryActivations.add(activation);return activation;
  }
}
