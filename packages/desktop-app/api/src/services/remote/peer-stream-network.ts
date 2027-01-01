import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
import { BlockList, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

export type PeerAddress = { address: string; port: number };
export type PeerRoute = { relayTicket?: string; certificate: string; endpoints: PeerAddress[]; publicKey: string };

export function streamKey() {
  const {privateKey} = generateKeyPairSync('x25519');
  const {x,d} = privateKey.export({format:'jwk'});
  return {publicKey:Buffer.from(x!, 'base64url').toString('hex'), secret:Buffer.from(d!, 'base64url').toString('hex')};
}

export function directAddresses() {
  return Object.entries(networkInterfaces()).flatMap(([name, interfaces]) => {
    if (/^(utun|tun|tap|tailscale|wg|zt|ipsec|ppp|lo\d|vpn)/i.test(name)) return [];
    return (interfaces ?? []).filter(i => !i.internal &&
      (/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(i.address) ||
       (i.family === 'IPv6' && /^[23][a-f0-9]{3}:/i.test(i.address) && !i.scopeid)))
      .map(i => i.address);
  }).sort((a,b) => Number(a.includes(':')) - Number(b.includes(':'))).slice(0,4);
}

// A subnet match only prioritizes an existing offer. The native dialer
// still checks every address and the TLS upgrade still pins the peer.
export function preferredLanEndpoint(endpoints: PeerAddress[]) {
  if (process.platform !== 'darwin') return;
  try {
    const lan = new BlockList();
    for (const [name, entries] of Object.entries(networkInterfaces())) {
      if (!/^en[0-9]+$/.test(name)) continue;
      for (const entry of entries ?? []) {
        if (entry.internal || entry.family !== 'IPv4' || !entry.cidr ||
            !/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(entry.address)) continue;
        const prefix = Number(entry.cidr.split('/')[1]);
        if (prefix > 0 && prefix < 32) lan.addSubnet(entry.address, prefix);
      }
    }
    return endpoints.find(peer => isIPv4(peer?.address) && lan.check(peer.address));
  } catch { return; } // A network change must never prevent the normal dial.
}

// Each helper owns one isolated WireGuard stack. The parent's pipe and the
// authenticated stream lifetime bound the child. Keys never appear in argv.
export function startWireGuard(config: {peerKey:string; localPort:number} | {secret:string; offer:PeerRoute}, startupMs = 13000) {
  const devRoot = process.env.NODE_ENV === 'development' && process.env.AGLIT_DEV_SOURCE_ROOT;
  const file = process.platform === 'win32' ? 'aglit-wireguard.exe' : 'aglit-wireguard';
  const binary = devRoot ? path.join(devRoot,'packages/desktop-app/.build/wireguard',process.arch,file)
    : path.join(process.resourcesPath,'wireguard',file);
  return new Promise<{port:number; publicKey:string; close:()=>void}>((resolve,reject) => {
    const child = spawn(binary,[],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    const close = () => { if (child.exitCode === null && !child.killed) child.kill(); };
    const role = 'localPort' in config ? 'listener' : 'dialer';
    const fail = (reason: string, retryable = false) => {
      clearTimeout(timer);
      close();
      reject(Object.assign(Error(`Direct WireGuard connection unavailable (${role}: ${reason}).`), { retryable }));
    };
    const timer = setTimeout(() => fail('startup timed out'),startupMs);
    child.once('error',(error: NodeJS.ErrnoException) => fail('launch ' + (error.code ?? 'failed')));
    child.once('exit',(code,signal) => fail('early exit ' + (signal ?? code), role === 'dialer' && code === 1));
    child.stdin.on('error',() => fail('input closed'));
    child.stdout.on('error',() => fail('output closed'));
    let response = '';
    child.stdout.on('data', chunk => {
      response += chunk;
      if (response.length>256) return fail('invalid response');
      if (!response.endsWith('\n')) return;
      try {
        const {port,publicKey} = JSON.parse(response);
        if (!Number.isInteger(port) || port<1024 || port>65535 ||
            ('localPort' in config && !/^[a-f0-9]{64}$/.test(publicKey))) return fail('invalid response');
        clearTimeout(timer);
        resolve({port,publicKey,close});
      } catch { fail('invalid response'); }
    });
    child.stdin.write(JSON.stringify(config)+'\n');
  });
}
