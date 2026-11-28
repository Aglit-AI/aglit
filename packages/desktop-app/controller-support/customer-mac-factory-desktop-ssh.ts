import { isSharedAdmin, assertCustomerMacCredential, customerMacGuestUser, type CustomerMacCredentialPolicy } from './customer-mac-credential-policy';
import { isIP } from 'node:net';
import type { CustomerMacDesktopQuery } from './customer-mac-first-desktop';
import { canonicalDesktopJson, checkCustomerMacDesktopContract } from './customer-mac-desktop-credential-store';

const failed = () => new Error('The original mini computer desktop transport is unavailable; its setup is preserved');
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
const requirement = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"';
const streamMarker = 'aglit-customer-desktop-private-stream-v1';
const privateHeader = () => `IFS= read -r marker; test "$marker" = ${quote(streamMarker)}`;
const target = '/usr/local/libexec/aglit-customer/customer-guest-desktop-observer';

export interface CustomerMacFactoryDesktopSshDependencies {
  /** Original controller-derived capabilities; never renderer fields or ambient SSH configuration. */
  credentialPolicy?: CustomerMacCredentialPolicy;
  vmId: string; restoreId: string; tart: string; tartHome: string; identity: string; knownHosts: string;
  observerSha256: string; observerBytes: number;
  assertOriginal(): Promise<void>;
  observerBytesVerified(): Promise<Buffer>;
  command(executable: string, args: string[], timeout: number, input: Buffer | undefined, deadline: number): Promise<string>;
}

/** Fixed signed observer only. No arbitrary command/path/guest username or worker-gate extension. */
export class CustomerMacFactoryDesktopSsh {
  private installed = false;
  constructor(private readonly deps: CustomerMacFactoryDesktopSshDependencies) {
    if (!/^aglit-[0-9a-f-]{36}$/.test(deps.vmId) || !/^[0-9a-f-]{36}$/.test(deps.restoreId) ||
        !/^[0-9a-f]{64}$/.test(deps.observerSha256) || !Number.isSafeInteger(deps.observerBytes) ||
        deps.observerBytes < 1 || deps.observerBytes > 1048576) throw failed();
  }
  async privateAddress(deadline: number): Promise<string> {
    await this.deps.assertOriginal();
    const ip = await this.deps.command(this.deps.tart, ['ip', this.deps.vmId, '--wait', '60'], 60000, undefined, deadline);
    // Tart's default shared-network guest is private IPv4. No DNS/user-selected destination.
    if (isIP(ip) !== 4 || !/^(?:10\.|192\.168\.)[0-9.]+$/.test(ip)) throw failed();
    await this.deps.assertOriginal(); return ip;
  }
  private async args(deadline: number): Promise<string[]> {
    const ip = await this.privateAddress(deadline);
    return ['-F', '/dev/null', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'IdentityAgent=none', '-o', 'IdentitiesOnly=yes',
      '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
      '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
      '-o', 'GlobalKnownHostsFile=/dev/null',
      '-o', `UserKnownHostsFile=${this.deps.knownHosts}`, '-i', this.deps.identity,
      '-o', `HostKeyAlias=aglit-guest-${this.deps.vmId}`, `${customerMacGuestUser(this.deps)}@${ip}`];
  }
  private async run(script: string, input: Buffer | undefined, deadline: number): Promise<string> {
    const args = await this.args(deadline);
    return this.deps.command('/usr/bin/ssh', [...args, script], 60000, input, deadline);
  }
  private verifyTarget(): string {
    return [
      'test "$(/usr/bin/id -u)" = 0',
      'test ! -L /usr/local; test ! -L /usr/local/libexec; test ! -L /usr/local/libexec/aglit-customer',
      'for p in /usr/local /usr/local/libexec /usr/local/libexec/aglit-customer; do test -d "$p"; test "$(/usr/bin/stat -f %u "$p")" = 0; case "$(/usr/bin/stat -f %Lp "$p")" in 755|700) ;; *) exit 1;; esac; done',
      `test -f ${quote(target)}; test ! -L ${quote(target)}`,
      `test "$(/usr/bin/stat -f %u ${quote(target)})" = 0; test "$(/usr/bin/stat -f %l ${quote(target)})" = 1`,
      `test "$(/usr/bin/stat -f %Lp ${quote(target)})" = 755`,
      `test "$(/usr/bin/stat -f %z ${quote(target)})" = ${quote(String(this.deps.observerBytes))}`,
      `test "$(/usr/bin/shasum -a 256 ${quote(target)} | /usr/bin/cut -d ' ' -f 1)" = ${quote(this.deps.observerSha256)}`,
      `/usr/bin/codesign --verify --strict -R ${quote(requirement)} ${quote(target)}`,
    ].join('\n');
  }
  /** Continuation reads only the already admitted original observer. */
  async admitExistingObserver(credential:Readonly<Buffer>,deadline:number):Promise<void>{
    assertCustomerMacCredential(this.deps,credential);await this.deps.assertOriginal();
    const input=Buffer.concat([credential,Buffer.from('\n'+streamMarker+'\n')]);
    const command='set -eu; umask 077\n'+privateHeader()+'\n'+this.verifyTarget()+"\nprintf 'observer-admitted\\n'";
    try{if(await this.run(`/usr/bin/sudo -k -S -p '' -- /bin/sh -c ${quote(command)}`,input,deadline)!=='observer-admitted')throw failed();
      await this.deps.assertOriginal();this.installed=true;
    }finally{input.fill(0);}
  }
  async installObserver(credential: Readonly<Buffer>, deadline: number): Promise<void> {
    if (this.installed) return;
    assertCustomerMacCredential(this.deps, credential);
    await this.deps.assertOriginal();
    const bytes = await this.deps.observerBytesVerified();
    const install = [
      'set -eu; umask 077', privateHeader(), 'test "$(/usr/bin/id -u)" = 0',
      'test ! -L /usr/local; test ! -L /usr/local/libexec; test ! -L /usr/local/libexec/aglit-customer',
      'for p in /usr/local /usr/local/libexec /usr/local/libexec/aglit-customer; do test -d "$p"; test "$(/usr/bin/stat -f %u "$p")" = 0; case "$(/usr/bin/stat -f %Lp "$p")" in 755|700) ;; *) exit 1;; esac; done',
      // Root-owned stream destination prevents a user-writable source-path race.
      'stage="$(/usr/bin/mktemp -d /usr/local/libexec/aglit-customer/.desktop-observer.XXXXXX)"',
      'trap \'/bin/rm -f "$stage/incoming"; /bin/rmdir "$stage"\' EXIT',
      'test -d "$stage"; test ! -L "$stage"; test "$(/usr/bin/stat -f %u "$stage")" = 0; test "$(/usr/bin/stat -f %Lp "$stage")" = 700',
      'set -C; /bin/cat > "$stage/incoming"',
      `test "$(/usr/bin/stat -f %z "$stage/incoming")" = ${quote(String(this.deps.observerBytes))}`,
      `test "$(/usr/bin/shasum -a 256 "$stage/incoming" | /usr/bin/cut -d ' ' -f 1)" = ${quote(this.deps.observerSha256)}`,
      `/usr/bin/codesign --verify --strict -R ${quote(requirement)} "$stage/incoming"`,
      `if test -e ${quote(target)}; then`, this.verifyTarget(),
      `else test ! -L ${quote(target)}; /usr/bin/install -o root -g wheel -m 755 "$stage/incoming" ${quote(target)}; fi`,
      this.verifyTarget(),
      'printf "observer-admitted\\n"',
    ].join('\n');
    if (bytes.length !== this.deps.observerBytes) { bytes.fill(0); throw failed(); }
    const packet = Buffer.concat([credential, Buffer.from('\n' + streamMarker + '\n'), bytes]); bytes.fill(0);
    try {
      const output = await this.run(`/usr/bin/sudo -k -S -p '' -- /bin/sh -c ${quote(install)}`, packet, deadline);
      if (output !== 'observer-admitted') throw failed();
      await this.deps.assertOriginal(); this.installed = true;
    } finally { packet.fill(0); }
  }
  async observe(query: CustomerMacDesktopQuery, credential: Readonly<Buffer>, deadline: number): Promise<string> {
    assertCustomerMacCredential(this.deps, credential); checkCustomerMacDesktopContract(query, 'query');
    if (isSharedAdmin(query) !== isSharedAdmin(this.deps)) throw failed();
    if (!this.installed) throw failed();
    const input = Buffer.concat([credential, Buffer.from('\n' + streamMarker + '\n'), Buffer.from(canonicalDesktopJson(query) + '\n')]);
    const command = `set -eu; umask 077\n${privateHeader()}\n${this.verifyTarget()}\ncd /\nexec ${quote(target)} --observe`;
    try { return await this.run(`/usr/bin/sudo -k -S -p '' -- /bin/sh -c ${quote(command)}`, input, deadline); }
    finally { input.fill(0); }
  }
  async shutdown(credential: Readonly<Buffer>, deadline: number): Promise<void> {
    assertCustomerMacCredential(this.deps, credential);
    if (!this.installed || deadline - performance.now() < 75000) throw failed();
    const input = Buffer.concat([credential, Buffer.from('\n' + streamMarker + '\n')]);
    try {
      // A one-minute native grace lets SSH acknowledge exit zero before the VM closes.
      // Old-child loss is never accepted merely because shutdown input was sent.
      const program = `set -eu\n${privateHeader()}\ntest "$(/usr/bin/id -u)" = 0\n/sbin/shutdown -h +1 >/dev/null 2>&1\nprintf 'shutdown-scheduled\\n'`;
      if (await this.run(`/usr/bin/sudo -k -S -p '' -- /bin/sh -c ${quote(program)}`, input, deadline) !== 'shutdown-scheduled') throw failed();
    } finally { input.fill(0); }
  }
}
